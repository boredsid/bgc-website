import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { formatEventWhen } from '../lib/event-date';

const WORKER_URL = import.meta.env.PUBLIC_WORKER_URL || 'https://api.boardgamecompany.in';

type ScoringType =
  | 'individual_vp'
  | 'individual_rank'
  | 'single_winner'
  | 'team_vp'
  | 'team_win_loss';

type TournamentStatus = 'scheduled' | 'in_progress' | 'completed';
type RoundStatus = 'pending' | 'in_progress' | 'completed';
type ActiveView = 'standings' | 'tables';

interface PublicLeaderboardEvent {
  name: string;
  date: string;
  end_date: string | null;
  is_all_day: boolean;
  venue_name: string | null;
}

interface PublicTournamentSummary {
  id: string;
  name: string;
  format: 'tabletop_tour';
  status: TournamentStatus;
  updated_at: string;
  event: PublicLeaderboardEvent | null;
  player_count: number;
  rounds_total: number;
  rounds_completed: number;
  tables_total: number;
  tables_scored: number;
}

interface PublicPlayerRoundSlot {
  round_number: number;
  table_number: number;
  copy_number: number;
  game_title: string;
  scoring_type: ScoringType;
  scored: boolean;
  table_rank: number | null;
  round_score: number | null;
  bonus_awarded: boolean;
  is_table_win: boolean;
  raw_vp: number | null;
  manual_rank: number | null;
  is_winner: boolean | null;
  team_label: string | null;
  tablemates: string[];
}

interface PublicStandingRow {
  rank: number;
  player_id: string;
  display_name: string;
  total_score: number;
  rounds_played: number;
  table_wins: number;
  highest_round_score: number;
  bonus_count: number;
  rounds: PublicPlayerRoundSlot[];
}

interface PublicRoundTablePlayer {
  player_id: string;
  display_name: string;
  table_rank: number | null;
  round_score: number | null;
  bonus_awarded: boolean;
  is_winner: boolean | null;
  raw_vp: number | null;
  team_label: string | null;
}

interface PublicRoundTable {
  table_number: number;
  copy_number: number;
  game_title: string;
  scoring_type: string;
  scored: boolean;
  players: PublicRoundTablePlayer[];
}

interface PublicRoundOverview {
  round_number: number;
  status: RoundStatus;
  tables: PublicRoundTable[];
}

interface PublicTournamentLeaderboard {
  id: string;
  name: string;
  format: 'tabletop_tour';
  status: TournamentStatus;
  updated_at: string;
  event: PublicLeaderboardEvent | null;
  rounds_total: number;
  rounds_completed: number;
  tables_total: number;
  tables_scored: number;
  standings: PublicStandingRow[];
  rounds: PublicRoundOverview[];
}

interface LeaderboardIndexResponse {
  tournaments: PublicTournamentSummary[];
  tournament: PublicTournamentLeaderboard | null;
}

interface LeaderboardDetailResponse {
  tournament: PublicTournamentLeaderboard;
}

function formatScore(val: number | null | undefined): string {
  if (val === null || val === undefined || !Number.isFinite(val)) return '—';
  const rounded = Math.round(val * 100) / 100;
  const normalized = rounded === 0 ? 0 : rounded;
  return Number(normalized.toFixed(2)).toString();
}

function formatOrdinal(n: number): string {
  const abs = Math.abs(n);
  if (!Number.isInteger(abs)) return formatScore(n);
  const mod100 = abs % 100;
  if (mod100 >= 11 && mod100 <= 13) return `${n}th`;
  switch (abs % 10) {
    case 1:
      return `${n}st`;
    case 2:
      return `${n}nd`;
    case 3:
      return `${n}rd`;
    default:
      return `${n}th`;
  }
}

function formatPlaceFromTable(
  rank: number | null | undefined,
  isTableWin: boolean,
  tablePlayers?: PublicRoundTablePlayer[],
): string | null {
  if (rank === null || rank === undefined || !Number.isFinite(rank)) return null;
  if (tablePlayers && tablePlayers.length > 0) {
    const sameRankCount = tablePlayers.filter(
      (p) => p.table_rank !== null && Math.abs(p.table_rank - rank) < 1e-6,
    ).length;
    if (sameRankCount > 1) {
      const betterCount = tablePlayers.filter(
        (p) => p.table_rank !== null && p.table_rank < rank - 1e-6,
      ).length;
      return `T-${formatOrdinal(betterCount + 1)}`;
    }
    return formatOrdinal(Math.round(rank));
  }
  if (isTableWin && rank > 1) return 'T-1st';
  if (!Number.isInteger(rank)) return `T-${formatOrdinal(Math.floor(rank))}`;
  return formatOrdinal(rank);
}

function formatOutcomeTag(
  scoringType: string,
  opts: {
    tableRank: number | null;
    isWinner: boolean | null;
    isTableWin: boolean;
    teamLabel: string | null;
  },
  tablePlayers?: PublicRoundTablePlayer[],
): string | null {
  if (scoringType === 'single_winner') {
    if (opts.isWinner === true) return 'Winner';
    if (opts.isWinner === false) return 'Played';
    return null;
  }
  if (scoringType === 'team_win_loss') {
    if (opts.isWinner === true) {
      return opts.teamLabel ? `Winning Team · ${opts.teamLabel}` : 'Winning Team';
    }
    if (opts.isWinner === false) {
      return opts.teamLabel ? opts.teamLabel : 'Other Team';
    }
    return null;
  }
  return formatPlaceFromTable(opts.tableRank, opts.isTableWin, tablePlayers);
}

function statusMeta(status: TournamentStatus): {
  label: string;
  bg: string;
  color: string;
  pulse?: boolean;
} {
  if (status === 'in_progress') {
    return { label: 'Live Now', bg: '#F47B20', color: '#FFFFFF', pulse: true };
  }
  if (status === 'scheduled') {
    return { label: 'Tables Ready', bg: '#FFD166', color: '#1A1A1A' };
  }
  return { label: 'Final Results', bg: '#1A1A1A', color: '#FFFFFF' };
}

function rankPillStyle(rank: number, hasScores: boolean): { bg: string; color: string; label: string } {
  if (!hasScores) {
    return { bg: '#FFFFFF', color: '#1A1A1A', label: '—' };
  }
  if (rank === 1) return { bg: '#FFD166', color: '#1A1A1A', label: '1' };
  if (rank === 2) return { bg: '#E5E7EB', color: '#1A1A1A', label: '2' };
  if (rank === 3) return { bg: '#FDBA74', color: '#1A1A1A', label: '3' };
  return { bg: '#FFFFFF', color: '#1A1A1A', label: String(rank) };
}

function defaultRoundNumber(tournament: PublicTournamentLeaderboard): number {
  if (tournament.rounds.length === 0) return 1;
  const sorted = [...tournament.rounds].sort((a, b) => a.round_number - b.round_number);
  const inProgress = sorted.find((r) => r.status === 'in_progress');
  if (inProgress) return inProgress.round_number;
  if (tournament.status === 'completed') {
    return sorted[sorted.length - 1].round_number;
  }
  const pending = sorted.find((r) => r.status === 'pending');
  if (pending) return pending.round_number;
  return sorted[0].round_number;
}

function formatUpdatedAgo(fetchedAt: number | null, now: number): string {
  if (!fetchedAt) return '';
  const diffSec = Math.max(0, Math.floor((now - fetchedAt) / 1000));
  if (diffSec < 45) return 'Updated just now';
  const mins = Math.floor(diffSec / 60);
  if (mins < 60) return `Updated ${mins}m ago`;
  const hrs = Math.floor(mins / 60);
  return `Updated ${hrs}h ago`;
}

function formatEventMeta(tournamentName: string, event: PublicLeaderboardEvent | null): string | null {
  if (!event) return null;
  const parts: string[] = [];
  if (event.name.trim().toLowerCase() !== tournamentName.trim().toLowerCase()) {
    parts.push(event.name);
  }
  parts.push(formatEventWhen(event, 'short'));
  if (event.venue_name) parts.push(event.venue_name);
  return parts.join(' · ');
}

function findBestPlayerMatch(
  standings: PublicStandingRow[],
  rawQuery: string,
): PublicStandingRow | null {
  const q = rawQuery.trim().toLowerCase();
  if (!q) return null;
  const exact = standings.find((p) => p.display_name.trim().toLowerCase() === q);
  if (exact) return exact;
  const prefix = standings.find((p) => p.display_name.trim().toLowerCase().startsWith(q));
  if (prefix) return prefix;
  const contains = standings.find((p) => p.display_name.trim().toLowerCase().includes(q));
  return contains ?? null;
}

async function copyText(text: string): Promise<boolean> {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    try {
      const ta = document.createElement('textarea');
      ta.value = text;
      ta.setAttribute('readonly', '');
      ta.style.position = 'fixed';
      ta.style.opacity = '0';
      document.body.appendChild(ta);
      ta.select();
      const ok = document.execCommand('copy');
      document.body.removeChild(ta);
      return ok;
    } catch {
      return false;
    }
  }
}

function buildScheduleText(
  tournament: PublicTournamentLeaderboard,
  player: PublicStandingRow,
  tableLookup: Map<string, PublicRoundTable>,
  multiCopyRounds: Set<string>,
): string {
  const lines: string[] = [`${tournament.name} — ${player.display_name}`];
  const eventLine = formatEventMeta(tournament.name, tournament.event);
  if (eventLine) lines.push(eventLine);
  if (tournament.tables_scored > 0) {
    const bonusPart = player.bonus_count > 0 ? ` · ${player.bonus_count}★ bonus` : '';
    lines.push(
      `Rank #${player.rank} · ${formatScore(player.total_score)} pts (${player.rounds_played}/${tournament.rounds_total} rounds scored${bonusPart})`,
    );
  }

  const orderedSlots = [...player.rounds].sort((a, b) => a.round_number - b.round_number);
  for (const slot of orderedSlots) {
    lines.push('');
    const copyKey = `${slot.round_number}:${slot.game_title}`;
    const copyTag =
      multiCopyRounds.has(copyKey) || slot.copy_number > 1 ? ` (Copy ${slot.copy_number})` : '';
    lines.push(`Round ${slot.round_number}: Table ${slot.table_number} — ${slot.game_title}${copyTag}`);
    if (slot.tablemates.length > 0) {
      lines.push(`  Playing with: ${slot.tablemates.join(', ')}`);
    }
    if (slot.scored) {
      const table = tableLookup.get(`${slot.round_number}:${slot.table_number}`);
      const outcome = formatOutcomeTag(
        slot.scoring_type,
        {
          tableRank: slot.table_rank,
          isWinner: slot.is_winner,
          isTableWin: slot.is_table_win,
          teamLabel: slot.team_label,
        },
        table?.players,
      );
      const details: string[] = [];
      if (outcome) details.push(outcome);
      if (slot.raw_vp !== null) details.push(`${formatScore(slot.raw_vp)} VP`);
      if (slot.bonus_awarded) details.push('★ Bonus');
      const detailStr = details.length > 0 ? ` (${details.join(', ')})` : '';
      lines.push(`  Result: ${formatScore(slot.round_score)} pts${detailStr}`);
    } else {
      lines.push('  Upcoming — scores pending');
    }
  }

  return lines.join('\n');
}

function RefreshIcon({ spinning }: { spinning: boolean }) {
  return (
    <svg
      width="16"
      height="16"
      viewBox="0 0 24 24"
      fill="none"
      aria-hidden="true"
      className={spinning ? 'animate-spin' : ''}
    >
      <path
        d="M21 12a9 9 0 1 1-2.64-6.36"
        stroke="currentColor"
        strokeWidth="2.5"
        strokeLinecap="round"
      />
      <path
        d="M21 3v6h-6"
        stroke="currentColor"
        strokeWidth="2.5"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  );
}

function SearchIcon() {
  return (
    <svg width="18" height="18" viewBox="0 0 24 24" fill="none" aria-hidden="true">
      <circle cx="11" cy="11" r="7" stroke="currentColor" strokeWidth="2.5" />
      <path d="M21 21l-4.35-4.35" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" />
    </svg>
  );
}

function LoadingSkeleton() {
  return (
    <div className="space-y-6" aria-busy="true" aria-label="Loading tournament leaderboard">
      <div
        className="rounded-2xl bg-white p-6 animate-pulse"
        style={{ border: 'var(--border-thick)', boxShadow: 'var(--shadow-md)' }}
      >
        <div className="h-6 w-28 rounded-full bg-black/10 mb-3" />
        <div className="h-8 w-2/3 max-w-md rounded-lg bg-black/10 mb-3" />
        <div className="h-4 w-1/2 max-w-xs rounded bg-black/10 mb-5" />
        <div className="flex flex-wrap gap-2">
          <div className="h-8 w-28 rounded-full bg-black/10" />
          <div className="h-8 w-28 rounded-full bg-black/10" />
          <div className="h-8 w-28 rounded-full bg-black/10" />
        </div>
      </div>

      <div className="flex flex-wrap gap-3">
        <div className="h-12 flex-1 min-w-[220px] rounded-xl bg-black/10 animate-pulse" />
        <div className="h-12 w-32 rounded-xl bg-black/10 animate-pulse" />
      </div>

      <div
        className="rounded-2xl bg-white overflow-hidden animate-pulse"
        style={{ border: 'var(--border-thick)', boxShadow: 'var(--shadow-md)' }}
      >
        <div className="h-12 bg-[#FAFAF5]" style={{ borderBottom: 'var(--border)' }} />
        <div className="divide-y divide-black/10">
          {Array.from({ length: 6 }).map((_, i) => (
            <div key={i} className="px-5 py-4 flex items-center justify-between gap-4">
              <div className="flex items-center gap-3">
                <div className="h-8 w-8 rounded-full bg-black/10" />
                <div className="h-5 w-40 rounded bg-black/10" />
              </div>
              <div className="h-5 w-16 rounded bg-black/10" />
            </div>
          ))}
        </div>
      </div>
    </div>
  );
}

export default function Leaderboard() {
  const [tournaments, setTournaments] = useState<PublicTournamentSummary[]>([]);
  const [tournament, setTournament] = useState<PublicTournamentLeaderboard | null>(null);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [switchingTournament, setSwitchingTournament] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const [selectedPlayerId, setSelectedPlayerId] = useState<string | null>(null);
  const [activeView, setActiveView] = useState<ActiveView>('standings');
  const [selectedRound, setSelectedRound] = useState<number>(1);
  const [searchQuery, setSearchQuery] = useState('');
  const [lastFetchedAt, setLastFetchedAt] = useState<number | null>(null);
  const [nowTick, setNowTick] = useState<number>(() => Date.now());
  const [scheduleCopied, setScheduleCopied] = useState(false);

  const requestSeqRef = useRef(0);
  const tournamentsCountRef = useRef(0);
  const searchInputRef = useRef<HTMLInputElement | null>(null);
  const topAnchorRef = useRef<HTMLDivElement | null>(null);
  const copyTimerRef = useRef<number | null>(null);

  // Tick relative timestamp while mounted
  useEffect(() => {
    const id = window.setInterval(() => setNowTick(Date.now()), 15000);
    return () => window.clearInterval(id);
  }, []);

  useEffect(() => {
    return () => {
      if (copyTimerRef.current) window.clearTimeout(copyTimerRef.current);
    };
  }, []);

  const syncUrlParams = useCallback(
    (
      next: { tournamentId?: string | null; playerId?: string | null },
      mode: 'push' | 'replace' = 'push',
      totalTournaments?: number,
    ) => {
      const count = totalTournaments ?? tournamentsCountRef.current;
      const url = new URL(window.location.href);
      if (next.tournamentId !== undefined) {
        if (next.tournamentId && (count > 1 || url.searchParams.has('tournament'))) {
          url.searchParams.set('tournament', next.tournamentId);
        } else {
          url.searchParams.delete('tournament');
        }
      }
      if (next.playerId !== undefined) {
        if (next.playerId) {
          url.searchParams.set('player', next.playerId);
        } else {
          url.searchParams.delete('player');
        }
      }
      if (url.toString() === window.location.href) return;
      if (mode === 'replace') {
        window.history.replaceState({}, '', url);
      } else {
        window.history.pushState({}, '', url);
      }
    },
    [],
  );

  const fetchIndex = useCallback(
    async (opts: {
      requestedTournamentId?: string | null;
      preserveRound?: boolean;
      preservePlayerId?: string | null;
      isRefresh?: boolean;
    } = {}) => {
      const seq = ++requestSeqRef.current;
      if (opts.isRefresh) {
        setRefreshing(true);
      } else {
        setLoading(true);
      }
      setError(null);

      try {
        const qs = opts.requestedTournamentId
          ? `?tournament=${encodeURIComponent(opts.requestedTournamentId)}`
          : '';
        let res = await fetch(`${WORKER_URL}/api/leaderboard${qs}`, { cache: 'no-store' });
        let fellBackFromStaleParam = false;

        // If a stale/unpublished ?tournament= param returns 404, fall back to the default feed.
        if (res.status === 404 && opts.requestedTournamentId) {
          res = await fetch(`${WORKER_URL}/api/leaderboard`, { cache: 'no-store' });
          fellBackFromStaleParam = true;
        }
        if (!res.ok) {
          throw new Error(`Unable to reach leaderboard (HTTP ${res.status})`);
        }
        let data = (await res.json()) as LeaderboardIndexResponse;

        if (!data.tournament && data.tournaments.length > 0 && opts.requestedTournamentId && !fellBackFromStaleParam) {
          const fallbackRes = await fetch(`${WORKER_URL}/api/leaderboard`, { cache: 'no-store' });
          if (fallbackRes.ok) {
            data = (await fallbackRes.json()) as LeaderboardIndexResponse;
            fellBackFromStaleParam = true;
          }
        }

        if (seq !== requestSeqRef.current) return;

        tournamentsCountRef.current = data.tournaments.length;
        setTournaments(data.tournaments);
        setTournament(data.tournament);
        setLastFetchedAt(Date.now());
        setNowTick(Date.now());

        if (data.tournament) {
          const loaded = data.tournament;
          if (opts.preserveRound) {
            setSelectedRound((prev) =>
              loaded.rounds.some((r) => r.round_number === prev)
                ? prev
                : defaultRoundNumber(loaded),
            );
          } else {
            setSelectedRound(defaultRoundNumber(loaded));
          }

          const desiredPlayer = fellBackFromStaleParam ? null : (opts.preservePlayerId ?? null);
          if (desiredPlayer && loaded.standings.some((p) => p.player_id === desiredPlayer)) {
            setSelectedPlayerId(desiredPlayer);
          } else {
            setSelectedPlayerId(null);
            if (opts.preservePlayerId) {
              syncUrlParams({ playerId: null }, 'replace', data.tournaments.length);
            }
          }

          // If the requested tournament ID fell back to another tournament, update URL
          if (opts.requestedTournamentId && opts.requestedTournamentId !== loaded.id) {
            syncUrlParams(
              { tournamentId: data.tournaments.length > 1 ? loaded.id : null, playerId: null },
              'replace',
              data.tournaments.length,
            );
          }
        } else {
          setSelectedPlayerId(null);
          if (fellBackFromStaleParam) {
            syncUrlParams({ tournamentId: null, playerId: null }, 'replace', 0);
          }
        }
      } catch (err) {
        if (seq !== requestSeqRef.current) return;
        setError(err instanceof Error ? err.message : 'Something went wrong loading standings.');
      } finally {
        if (seq === requestSeqRef.current) {
          setLoading(false);
          setRefreshing(false);
          setSwitchingTournament(false);
        }
      }
    },
    [syncUrlParams],
  );

  const fetchTournamentById = useCallback(
    async (
      id: string,
      opts: { preservePlayerId?: string | null; pushHistory?: boolean } = {},
    ) => {
      const seq = ++requestSeqRef.current;
      setSwitchingTournament(true);
      setError(null);

      try {
        const res = await fetch(`${WORKER_URL}/api/leaderboard/${encodeURIComponent(id)}`, {
          cache: 'no-store',
        });
        if (res.status === 404) {
          await fetchIndex({ requestedTournamentId: null });
          return;
        }
        if (!res.ok) {
          throw new Error(`Unable to load tournament (HTTP ${res.status})`);
        }
        const data = (await res.json()) as LeaderboardDetailResponse;
        if (seq !== requestSeqRef.current) return;

        const loaded = data.tournament;
        setTournament(loaded);
        setTournaments((prev) =>
          prev.map((item) =>
            item.id === loaded.id
              ? {
                  ...item,
                  name: loaded.name,
                  status: loaded.status,
                  updated_at: loaded.updated_at,
                  player_count: loaded.standings.length,
                  rounds_total: loaded.rounds_total,
                  rounds_completed: loaded.rounds_completed,
                  tables_total: loaded.tables_total,
                  tables_scored: loaded.tables_scored,
                }
              : item,
          ),
        );
        setSelectedRound(defaultRoundNumber(loaded));
        setSearchQuery('');
        setLastFetchedAt(Date.now());
        setNowTick(Date.now());

        const validPlayer =
          opts.preservePlayerId &&
          loaded.standings.some((p) => p.player_id === opts.preservePlayerId)
            ? opts.preservePlayerId
            : null;
        setSelectedPlayerId(validPlayer);

        if (opts.pushHistory) {
          syncUrlParams({ tournamentId: loaded.id, playerId: validPlayer }, 'push');
        }
      } catch (err) {
        if (seq !== requestSeqRef.current) return;
        setError(err instanceof Error ? err.message : 'Unable to switch tournament.');
      } finally {
        if (seq === requestSeqRef.current) {
          setSwitchingTournament(false);
        }
      }
    },
    [fetchIndex, syncUrlParams],
  );

  // Initial load from URL params
  useEffect(() => {
    const params = new URLSearchParams(window.location.search);
    const initialTournament = params.get('tournament');
    const initialPlayer = params.get('player');
    fetchIndex({
      requestedTournamentId: initialTournament,
      preservePlayerId: initialPlayer,
    });
  }, [fetchIndex]);

  // Browser back/forward URL sync
  useEffect(() => {
    function onPopState() {
      const params = new URLSearchParams(window.location.search);
      const urlTournament = params.get('tournament');
      const urlPlayer = params.get('player');

      const targetTournamentId = urlTournament ?? tournaments[0]?.id ?? null;
      if (targetTournamentId && tournament && targetTournamentId !== tournament.id) {
        fetchTournamentById(targetTournamentId, {
          preservePlayerId: urlPlayer,
          pushHistory: false,
        });
        return;
      }

      if (urlPlayer && tournament?.standings.some((p) => p.player_id === urlPlayer)) {
        setSelectedPlayerId(urlPlayer);
      } else {
        setSelectedPlayerId(null);
      }
    }

    window.addEventListener('popstate', onPopState);
    return () => window.removeEventListener('popstate', onPopState);
  }, [fetchTournamentById, tournament, tournaments]);

  const sortedRounds = useMemo(
    () => (tournament ? [...tournament.rounds].sort((a, b) => a.round_number - b.round_number) : []),
    [tournament],
  );

  const roundNumbers = useMemo(() => {
    if (!tournament) return [];
    if (sortedRounds.length > 0) return sortedRounds.map((r) => r.round_number);
    return Array.from({ length: tournament.rounds_total }, (_, i) => i + 1);
  }, [sortedRounds, tournament]);

  const tableLookup = useMemo(() => {
    const map = new Map<string, PublicRoundTable>();
    if (!tournament) return map;
    for (const round of tournament.rounds) {
      for (const table of round.tables) {
        map.set(`${round.round_number}:${table.table_number}`, table);
      }
    }
    return map;
  }, [tournament]);

  const multiCopyRounds = useMemo(() => {
    const counts = new Map<string, number>();
    const multi = new Set<string>();
    if (!tournament) return multi;
    for (const round of tournament.rounds) {
      for (const table of round.tables) {
        const key = `${round.round_number}:${table.game_title}`;
        const next = (counts.get(key) ?? 0) + 1;
        counts.set(key, next);
        if (next > 1 || table.copy_number > 1) multi.add(key);
      }
    }
    return multi;
  }, [tournament]);

  const selectedPlayer = useMemo(() => {
    if (!tournament || !selectedPlayerId) return null;
    return tournament.standings.find((p) => p.player_id === selectedPlayerId) ?? null;
  }, [selectedPlayerId, tournament]);

  const filteredStandings = useMemo(() => {
    if (!tournament) return [];
    const q = searchQuery.trim().toLowerCase();
    if (!q) return tournament.standings;
    return tournament.standings.filter((p) => p.display_name.toLowerCase().includes(q));
  }, [searchQuery, tournament]);

  const bestSearchMatch = useMemo(() => {
    if (!tournament || !searchQuery.trim()) return null;
    return findBestPlayerMatch(tournament.standings, searchQuery);
  }, [searchQuery, tournament]);

  const activeRoundObj = useMemo(() => {
    if (sortedRounds.length === 0) return null;
    return sortedRounds.find((r) => r.round_number === selectedRound) ?? sortedRounds[0];
  }, [selectedRound, sortedRounds]);

  function openPlayer(playerId: string) {
    setSelectedPlayerId(playerId);
    setScheduleCopied(false);
    syncUrlParams({ tournamentId: tournament?.id ?? null, playerId }, 'push');
    topAnchorRef.current?.scrollIntoView({ behavior: 'smooth', block: 'start' });
  }

  function backToLeaderboard() {
    setSelectedPlayerId(null);
    setScheduleCopied(false);
    syncUrlParams({ tournamentId: tournament?.id ?? null, playerId: null }, 'push');
    window.requestAnimationFrame(() => searchInputRef.current?.focus());
  }

  function handleSearchKeyDown(e: React.KeyboardEvent<HTMLInputElement>) {
    if (e.key !== 'Enter' || !tournament) return;
    const match = findBestPlayerMatch(tournament.standings, searchQuery);
    if (match) {
      e.preventDefault();
      openPlayer(match.player_id);
    }
  }

  function handleRefresh() {
    fetchIndex({
      requestedTournamentId: tournament?.id ?? new URLSearchParams(window.location.search).get('tournament'),
      preserveRound: true,
      preservePlayerId: selectedPlayerId,
      isRefresh: true,
    });
  }

  async function handleCopySchedule() {
    if (!tournament || !selectedPlayer) return;
    const text = buildScheduleText(tournament, selectedPlayer, tableLookup, multiCopyRounds);
    const ok = await copyText(text);
    if (ok) {
      setScheduleCopied(true);
      if (copyTimerRef.current) window.clearTimeout(copyTimerRef.current);
      copyTimerRef.current = window.setTimeout(() => setScheduleCopied(false), 2200);
    }
  }

  if (loading && !tournament) {
    return <LoadingSkeleton />;
  }

  if (error && !tournament) {
    return (
      <div
        className="card-brutal p-8 sm:p-10 text-center max-w-xl mx-auto hover:!transform-none"
        style={{ background: '#FFFFFF' }}
      >
        <p className="font-heading font-bold text-2xl text-[#1A1A1A]">
          Couldn&apos;t load the leaderboard right now
        </p>
        <p className="text-sm text-[#1A1A1A]/70 mt-2">{error}</p>
        <button
          type="button"
          onClick={() =>
            fetchIndex({
              requestedTournamentId: new URLSearchParams(window.location.search).get('tournament'),
              preservePlayerId: new URLSearchParams(window.location.search).get('player'),
            })
          }
          className="btn btn-primary mt-6"
        >
          Try again
        </button>
      </div>
    );
  }

  if (tournaments.length === 0 || !tournament) {
    return (
      <div
        className="card-brutal p-8 sm:p-12 text-center max-w-xl mx-auto hover:!transform-none"
        style={{ background: '#FFFFFF' }}
      >
        <span className="pill pill-yellow mb-4">No Live Tournament</span>
        <h2 className="font-heading font-bold text-2xl sm:text-3xl text-[#1A1A1A]">
          Nothing on the board yet
        </h2>
        <p className="text-[#1A1A1A]/70 mt-3 text-base">
          No tournament leaderboard is live right now — check upcoming events on the Calendar.
        </p>
        <a href="/calendar" className="btn btn-primary mt-6">
          Check Event Calendar
        </a>
      </div>
    );
  }

  const badge = statusMeta(tournament.status);
  const eventLine = formatEventMeta(tournament.name, tournament.event);
  const hasScores = tournament.tables_scored > 0;
  const updatedLabel = formatUpdatedAgo(lastFetchedAt, nowTick);
  const normalizedSearch = searchQuery.trim().toLowerCase();

  return (
    <div ref={topAnchorRef} className="space-y-6">
      {/* Tournament Header Card */}
      <div className="card-brutal p-5 sm:p-7 hover:!transform-none">
        <div className="flex flex-col md:flex-row md:items-start md:justify-between gap-4">
          <div className="min-w-0">
            <div className="flex flex-wrap items-center gap-2.5 mb-2.5">
              <span
                className="inline-flex items-center gap-2 px-3.5 py-1 rounded-full font-heading font-bold text-xs uppercase tracking-wider"
                style={{
                  background: badge.bg,
                  color: badge.color,
                  border: 'var(--border)',
                  boxShadow: '3px 3px 0 #1A1A1A',
                }}
              >
                {badge.pulse && (
                  <span
                    className="inline-block w-2 h-2 rounded-full bg-white animate-pulse"
                    aria-hidden="true"
                  />
                )}
                {badge.label}
              </span>
              {updatedLabel && (
                <span className="text-xs font-medium text-[#1A1A1A]/55">{updatedLabel}</span>
              )}
            </div>

            <h2 className="font-heading font-bold text-2xl sm:text-3xl text-[#1A1A1A] leading-tight">
              {tournament.name}
            </h2>

            {eventLine && (
              <p className="text-sm sm:text-base text-[#1A1A1A]/70 mt-1.5 font-medium">
                {eventLine}
              </p>
            )}

            <div className="flex flex-wrap items-center gap-2 mt-4">
              <span className="pill">
                {tournament.standings.length}{' '}
                {tournament.standings.length === 1 ? 'Player' : 'Players'}
              </span>
              <span className="pill">
                {tournament.rounds_completed}/{tournament.rounds_total}{' '}
                {tournament.rounds_total === 1 ? 'Round' : 'Rounds'}
              </span>
              <span className="pill">
                {tournament.tables_scored}/{tournament.tables_total}{' '}
                {tournament.tables_total === 1 ? 'Table' : 'Tables'}
              </span>
            </div>
          </div>

          {tournaments.length > 1 && (
            <div className="w-full md:w-72 shrink-0">
              <label htmlFor="tournament-switcher" className="label-brutal">
                Switch Tournament
              </label>
              <select
                id="tournament-switcher"
                value={tournament.id}
                disabled={switchingTournament}
                onChange={(e) => {
                  const nextId = e.target.value;
                  if (nextId && nextId !== tournament.id) {
                    fetchTournamentById(nextId, { pushHistory: true });
                  }
                }}
                className="input-brutal cursor-pointer font-heading font-semibold text-sm"
              >
                {tournaments.map((t) => (
                  <option key={t.id} value={t.id}>
                    {t.name} · {statusMeta(t.status).label}
                  </option>
                ))}
              </select>
            </div>
          )}
        </div>

        {error && (
          <div
            className="mt-4 px-4 py-2.5 rounded-xl text-sm font-medium flex flex-wrap items-center justify-between gap-2"
            style={{ background: '#FFE5E5', border: '2px solid #1A1A1A' }}
          >
            <span>Refresh failed: {error}</span>
            <button
              type="button"
              onClick={handleRefresh}
              className="font-heading font-bold underline text-[#1A1A1A] bg-transparent border-0 cursor-pointer"
            >
              Retry
            </button>
          </div>
        )}
      </div>

      {/* Fast Event-Day Controls Bar */}
      <div className="flex flex-col gap-3">
        <div className="flex flex-col sm:flex-row items-stretch sm:items-center gap-3">
          {/* Player search input */}
          <div className="relative flex-1 min-w-0">
            <span className="pointer-events-none absolute left-4 top-1/2 -translate-y-1/2 text-[#1A1A1A]/55">
              <SearchIcon />
            </span>
            <input
              ref={searchInputRef}
              type="text"
              list="leaderboard-player-list"
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              onKeyDown={handleSearchKeyDown}
              placeholder="Find your name… (press Enter)"
              aria-label="Find your name"
              className="input-brutal"
              style={{ paddingLeft: '44px', paddingRight: searchQuery ? '42px' : '18px' }}
            />
            <datalist id="leaderboard-player-list">
              {tournament.standings.map((p) => (
                <option key={p.player_id} value={p.display_name} />
              ))}
            </datalist>
            {searchQuery && (
              <button
                type="button"
                onClick={() => {
                  setSearchQuery('');
                  searchInputRef.current?.focus();
                }}
                aria-label="Clear search"
                className="absolute right-3 top-1/2 -translate-y-1/2 w-7 h-7 rounded-full flex items-center justify-center font-heading font-bold text-base bg-[#FAFAF5] text-[#1A1A1A] hover:bg-[#FFD166] cursor-pointer"
                style={{ border: '2px solid #1A1A1A' }}
              >
                ×
              </button>
            )}
          </div>

          {/* Refresh button */}
          <button
            type="button"
            onClick={handleRefresh}
            disabled={refreshing || switchingTournament}
            className="btn btn-primary shrink-0"
            style={{ padding: '11px 22px' }}
          >
            <RefreshIcon spinning={refreshing || switchingTournament} />
            <span>{refreshing ? 'Refreshing…' : 'Refresh'}</span>
          </button>
        </div>

        {/* View switcher or Back to Leaderboard */}
        <div className="flex flex-wrap items-center justify-between gap-3">
          {selectedPlayer ? (
            <button
              type="button"
              onClick={backToLeaderboard}
              className="btn btn-secondary btn-sm"
            >
              ← Back to Leaderboard
            </button>
          ) : (
            <div className="inline-flex flex-wrap items-center gap-2" role="tablist" aria-label="Leaderboard view">
              <button
                type="button"
                role="tab"
                aria-selected={activeView === 'standings'}
                onClick={() => setActiveView('standings')}
                className={`pill cursor-pointer transition-transform ${
                  activeView === 'standings' ? 'pill-accent' : 'hover:-translate-y-0.5'
                }`}
              >
                Standings
              </button>
              <button
                type="button"
                role="tab"
                aria-selected={activeView === 'tables'}
                onClick={() => setActiveView('tables')}
                className={`pill cursor-pointer transition-transform ${
                  activeView === 'tables' ? 'pill-accent' : 'hover:-translate-y-0.5'
                }`}
              >
                Tables by Round
              </button>
            </div>
          )}

          {!selectedPlayer && activeView === 'standings' && searchQuery.trim() && (
            <span className="text-xs font-heading font-semibold text-[#1A1A1A]/65">
              Showing {filteredStandings.length} of {tournament.standings.length} players
            </span>
          )}

          {bestSearchMatch &&
            (selectedPlayer?.player_id !== bestSearchMatch.player_id) &&
            (selectedPlayer || activeView === 'tables') && (
              <button
                type="button"
                onClick={() => openPlayer(bestSearchMatch.player_id)}
                className="pill pill-yellow cursor-pointer text-xs"
              >
                Open {bestSearchMatch.display_name}&apos;s card →
              </button>
            )}
        </div>
      </div>

      {/* Main Content Area */}
      {selectedPlayer ? (
        /* Personal Player View */
        <div className="grid grid-cols-1 lg:grid-cols-[minmax(0,360px)_1fr] gap-6 items-start">
          {/* Left card: Player Summary */}
          <div className="card-brutal overflow-hidden hover:!transform-none">
            <div
              className="px-5 py-3.5 font-heading font-bold text-xs uppercase tracking-wider text-[#1A1A1A]"
              style={{ background: '#FFD166', borderBottom: 'var(--border)' }}
            >
              Player Summary
            </div>
            <div className="p-5 sm:p-6 space-y-5">
              <div className="flex items-start justify-between gap-3">
                <div className="min-w-0">
                  <h3 className="font-heading font-bold text-2xl sm:text-3xl text-[#1A1A1A] break-words">
                    {selectedPlayer.display_name}
                  </h3>
                  <p className="text-xs font-heading font-semibold text-[#1A1A1A]/60 mt-1">
                    {hasScores
                      ? `Ranked #${selectedPlayer.rank} of ${tournament.standings.length}`
                      : 'Tables assigned · waiting for Round 1 scores'}
                  </p>
                </div>
                {(() => {
                  const pill = rankPillStyle(selectedPlayer.rank, hasScores);
                  return (
                    <span
                      className="inline-flex items-center justify-center min-w-[44px] h-11 px-3 rounded-full font-heading font-bold text-base shrink-0 tabular-nums"
                      style={{
                        background: pill.bg,
                        color: pill.color,
                        border: 'var(--border)',
                        boxShadow: '3px 3px 0 #1A1A1A',
                      }}
                    >
                      {hasScores ? `#${pill.label}` : '—'}
                    </span>
                  );
                })()}
              </div>

              <div className="grid grid-cols-2 gap-3">
                <div
                  className="rounded-xl p-3.5"
                  style={{ background: '#FFF8E7', border: '2px solid #1A1A1A' }}
                >
                  <div className="label-brutal mb-1">Total Points</div>
                  <div className="font-heading font-bold text-2xl text-[#1A1A1A] tabular-nums">
                    {formatScore(selectedPlayer.total_score)}
                  </div>
                </div>
                <div
                  className="rounded-xl p-3.5"
                  style={{ background: '#FAFAF5', border: '2px solid #1A1A1A' }}
                >
                  <div className="label-brutal mb-1">Rounds Scored</div>
                  <div className="font-heading font-bold text-2xl text-[#1A1A1A] tabular-nums">
                    {selectedPlayer.rounds_played}
                    <span className="text-base text-[#1A1A1A]/50">/{tournament.rounds_total}</span>
                  </div>
                </div>
                <div
                  className="rounded-xl p-3.5"
                  style={{ background: '#FAFAF5', border: '2px solid #1A1A1A' }}
                >
                  <div className="label-brutal mb-1">Table Wins</div>
                  <div className="font-heading font-bold text-xl text-[#1A1A1A] tabular-nums">
                    {selectedPlayer.table_wins}
                  </div>
                </div>
                <div
                  className="rounded-xl p-3.5"
                  style={{ background: '#FAFAF5', border: '2px solid #1A1A1A' }}
                >
                  <div className="label-brutal mb-1">Breakaway Bonuses</div>
                  <div className="font-heading font-bold text-xl text-[#1A1A1A] tabular-nums">
                    {selectedPlayer.bonus_count > 0 ? (
                      <span>
                        {selectedPlayer.bonus_count}{' '}
                        <span className="text-[#F47B20]" aria-hidden="true">
                          ★
                        </span>
                      </span>
                    ) : (
                      '0'
                    )}
                  </div>
                </div>
              </div>

              <button
                type="button"
                onClick={handleCopySchedule}
                className="btn btn-secondary btn-sm w-full"
              >
                {scheduleCopied ? '✓ Schedule copied!' : 'Copy my schedule'}
              </button>
            </div>
          </div>

          {/* Right card: Your Rounds & Tables */}
          <div className="card-brutal overflow-hidden hover:!transform-none">
            <div
              className="px-5 py-3.5 font-heading font-bold text-xs uppercase tracking-wider text-white flex items-center justify-between gap-2"
              style={{ background: '#1A1A1A', borderBottom: 'var(--border)' }}
            >
              <span>Your Rounds &amp; Tables</span>
              <span className="text-white/70">
                {selectedPlayer.rounds.length}{' '}
                {selectedPlayer.rounds.length === 1 ? 'Round' : 'Rounds'}
              </span>
            </div>

            <div className="p-4 sm:p-5 space-y-4">
              {selectedPlayer.rounds.length === 0 ? (
                <p className="text-sm text-[#1A1A1A]/65 py-6 text-center">
                  No table assignments recorded for this player yet.
                </p>
              ) : (
                [...selectedPlayer.rounds]
                  .sort((a, b) => a.round_number - b.round_number)
                  .map((slot) => {
                    const tableObj = tableLookup.get(`${slot.round_number}:${slot.table_number}`);
                    const outcomeTag = slot.scored
                      ? formatOutcomeTag(
                          slot.scoring_type,
                          {
                            tableRank: slot.table_rank,
                            isWinner: slot.is_winner,
                            isTableWin: slot.is_table_win,
                            teamLabel: slot.team_label,
                          },
                          tableObj?.players,
                        )
                      : null;
                    const showCopy =
                      multiCopyRounds.has(`${slot.round_number}:${slot.game_title}`) ||
                      slot.copy_number > 1;

                    return (
                      <div
                        key={`slot-${slot.round_number}-${slot.table_number}`}
                        className="rounded-xl p-4 sm:p-5 space-y-3"
                        style={{
                          background: slot.scored ? '#FFFFFF' : '#FFF8E7',
                          border: '3px solid #1A1A1A',
                          boxShadow: '4px 4px 0 #1A1A1A',
                        }}
                      >
                        {/* Top pills: Round N + Table N */}
                        <div className="flex flex-wrap items-center gap-2">
                          <span className="pill pill-yellow">Round {slot.round_number}</span>
                          <span className="pill pill-accent text-sm sm:text-base">
                            Table {slot.table_number}
                          </span>
                          {showCopy && (
                            <span className="text-xs font-heading font-semibold text-[#1A1A1A]/60 ml-1">
                              Copy {slot.copy_number}
                            </span>
                          )}
                        </div>

                        {/* Game title */}
                        <div>
                          <h4 className="font-heading font-bold text-xl sm:text-2xl text-[#1A1A1A]">
                            {slot.game_title}
                          </h4>
                          {slot.tablemates.length > 0 && (
                            <p className="text-sm text-[#1A1A1A]/75 mt-1">
                              <span className="font-heading font-semibold text-[#1A1A1A]">
                                Playing with:{' '}
                              </span>
                              {slot.tablemates.join(', ')}
                            </p>
                          )}
                        </div>

                        {/* Result footer */}
                        <div
                          className="pt-3 flex flex-wrap items-center gap-2"
                          style={{ borderTop: '2px dashed rgba(26,26,26,0.18)' }}
                        >
                          {slot.scored ? (
                            <>
                              <span className="font-heading font-bold text-lg text-[#1A1A1A] tabular-nums mr-1">
                                {formatScore(slot.round_score)} pts
                              </span>
                              {outcomeTag && (
                                <span
                                  className="inline-flex items-center px-2.5 py-0.5 rounded-full font-heading font-bold text-xs"
                                  style={{
                                    background: slot.is_table_win ? '#A8E6CF' : '#FAFAF5',
                                    border: '2px solid #1A1A1A',
                                  }}
                                >
                                  {outcomeTag}
                                </span>
                              )}
                              {slot.raw_vp !== null && (
                                <span
                                  className="inline-flex items-center px-2.5 py-0.5 rounded-full font-heading font-semibold text-xs tabular-nums"
                                  style={{
                                    background: '#FFFFFF',
                                    border: '2px solid #1A1A1A',
                                  }}
                                >
                                  {formatScore(slot.raw_vp)} VP
                                </span>
                              )}
                              {slot.scoring_type === 'team_vp' && slot.team_label && (
                                <span
                                  className="inline-flex items-center px-2.5 py-0.5 rounded-full font-heading font-semibold text-xs"
                                  style={{
                                    background: '#FAFAF5',
                                    border: '2px solid #1A1A1A',
                                  }}
                                >
                                  {slot.team_label}
                                </span>
                              )}
                              {slot.bonus_awarded && (
                                <span
                                  className="inline-flex items-center px-2.5 py-0.5 rounded-full font-heading font-bold text-xs"
                                  style={{
                                    background: '#FFD166',
                                    border: '2px solid #1A1A1A',
                                  }}
                                >
                                  ★ Bonus
                                </span>
                              )}
                            </>
                          ) : (
                            <span className="text-sm font-medium text-[#1A1A1A]/60">
                              Upcoming — scores pending
                            </span>
                          )}
                        </div>
                      </div>
                    );
                  })
              )}
            </div>
          </div>
        </div>
      ) : activeView === 'standings' ? (
        /* Standings View */
        <div className="space-y-4">
          {tournament.status === 'scheduled' && !hasScores && (
            <div
              className="rounded-2xl px-5 py-4 font-heading font-semibold text-sm sm:text-base text-[#1A1A1A]"
              style={{
                background: '#FFD166',
                border: 'var(--border)',
                boxShadow: 'var(--shadow-sm)',
              }}
            >
              Tables are ready! Tap your name to see your games and table numbers for every round.
            </div>
          )}

          <div className="card-brutal overflow-hidden hover:!transform-none">
            {tournament.standings.length === 0 ? (
              <div className="p-10 text-center text-[#1A1A1A]/65 font-heading">
                No players listed for this tournament yet.
              </div>
            ) : filteredStandings.length === 0 ? (
              <div className="p-10 text-center space-y-3">
                <p className="text-[#1A1A1A]/70 font-heading font-semibold">
                  No player matches &ldquo;{searchQuery.trim()}&rdquo;.
                </p>
                <button
                  type="button"
                  onClick={() => setSearchQuery('')}
                  className="btn btn-secondary btn-sm"
                >
                  Clear search
                </button>
              </div>
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full border-collapse text-left">
                  <thead>
                    <tr
                      className="font-heading text-xs uppercase tracking-wider text-[#1A1A1A]"
                      style={{ background: '#FAFAF5', borderBottom: 'var(--border)' }}
                    >
                      <th className="py-3.5 pl-4 pr-2 sm:pl-5 w-16">Rank</th>
                      <th className="py-3.5 px-2 sm:px-3">Player</th>
                      {roundNumbers.map((rn) => (
                        <th
                          key={rn}
                          className="hidden md:table-cell py-3.5 px-2.5 text-right w-20 tabular-nums"
                        >
                          R{rn}
                        </th>
                      ))}
                      <th className="hidden sm:table-cell py-3.5 px-2.5 text-right w-20">Wins</th>
                      <th className="py-3.5 pl-2 pr-4 sm:pr-5 text-right w-24">Points</th>
                    </tr>
                  </thead>
                  <tbody>
                    {filteredStandings.map((row) => {
                      const pill = rankPillStyle(row.rank, hasScores);
                      const slotByRound = new Map(row.rounds.map((r) => [r.round_number, r]));
                      return (
                        <tr
                          key={row.player_id}
                          onClick={() => openPlayer(row.player_id)}
                          className="group cursor-pointer transition-colors hover:bg-[#FFF8E7]"
                          style={{ borderBottom: '2px solid rgba(26,26,26,0.1)' }}
                        >
                          <td className="py-3.5 pl-4 pr-2 sm:pl-5 align-middle">
                            <span
                              className="inline-flex items-center justify-center min-w-[32px] h-8 px-2 rounded-full font-heading font-bold text-xs tabular-nums"
                              style={{
                                background: pill.bg,
                                color: pill.color,
                                border: '2px solid #1A1A1A',
                              }}
                            >
                              {pill.label}
                            </span>
                          </td>
                          <td className="py-3.5 px-2 sm:px-3 align-middle">
                            <button
                              type="button"
                              onClick={(e) => {
                                e.stopPropagation();
                                openPlayer(row.player_id);
                              }}
                              className="text-left bg-transparent border-0 p-0 cursor-pointer block w-full"
                            >
                              <span className="font-heading font-bold text-base text-[#1A1A1A] group-hover:text-[#F47B20] transition-colors block">
                                {row.display_name}
                              </span>
                              <span className="text-xs font-medium text-[#1A1A1A]/50 group-hover:text-[#F47B20] transition-colors">
                                View tables →
                              </span>
                            </button>
                          </td>
                          {roundNumbers.map((rn) => {
                            const slot = slotByRound.get(rn);
                            return (
                              <td
                                key={rn}
                                className="hidden md:table-cell py-3.5 px-2.5 text-right text-sm tabular-nums align-middle"
                              >
                                {slot && slot.scored ? (
                                  <span className="inline-flex items-center justify-end gap-0.5 font-medium text-[#1A1A1A]">
                                    {formatScore(slot.round_score)}
                                    {slot.bonus_awarded && (
                                      <span
                                        className="text-[#F47B20] font-bold"
                                        title="Breakaway bonus"
                                      >
                                        ★
                                      </span>
                                    )}
                                  </span>
                                ) : (
                                  <span className="text-[#1A1A1A]/35">—</span>
                                )}
                              </td>
                            );
                          })}
                          <td className="hidden sm:table-cell py-3.5 px-2.5 text-right text-sm font-medium text-[#1A1A1A]/80 tabular-nums align-middle">
                            {row.table_wins}
                          </td>
                          <td className="py-3.5 pl-2 pr-4 sm:pr-5 text-right align-middle">
                            <span className="font-heading font-bold text-lg text-[#1A1A1A] tabular-nums">
                              {formatScore(row.total_score)}
                            </span>
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            )}
          </div>
        </div>
      ) : (
        /* Tables by Round View */
        <div className="space-y-5">
          {sortedRounds.length === 0 ? (
            <div className="card-brutal p-10 text-center text-[#1A1A1A]/65 font-heading hover:!transform-none">
              Rounds and table assignments haven&apos;t been published yet.
            </div>
          ) : (
            <>
              {/* Horizontal round selector pills */}
              <div
                className="flex items-center gap-2.5 overflow-x-auto pb-2"
                role="tablist"
                aria-label="Select round"
              >
                {sortedRounds.map((round) => {
                  const isActive = activeRoundObj?.round_number === round.round_number;
                  const scoredCount = round.tables.filter((t) => t.scored).length;
                  const dotColor =
                    round.status === 'completed'
                      ? '#16A34A'
                      : round.status === 'in_progress'
                        ? '#F47B20'
                        : '#9CA3AF';
                  return (
                    <button
                      key={round.round_number}
                      type="button"
                      role="tab"
                      aria-selected={isActive}
                      onClick={() => setSelectedRound(round.round_number)}
                      className={`pill shrink-0 inline-flex items-center gap-2 cursor-pointer transition-transform ${
                        isActive ? 'pill-yellow' : 'hover:-translate-y-0.5'
                      }`}
                    >
                      <span
                        className="inline-block w-2.5 h-2.5 rounded-full"
                        style={{ background: dotColor, border: '1.5px solid #1A1A1A' }}
                        aria-hidden="true"
                      />
                      <span>Round {round.round_number}</span>
                      <span className="text-xs opacity-65 tabular-nums">
                        {scoredCount}/{round.tables.length}
                      </span>
                    </button>
                  );
                })}
              </div>

              {/* Table cards grid */}
              {activeRoundObj && (
                <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-5">
                  {[...activeRoundObj.tables]
                    .sort((a, b) => a.table_number - b.table_number)
                    .map((table) => {
                      const orderedPlayers = table.scored
                        ? [...table.players].sort((a, b) => {
                            const ra = a.table_rank ?? Number.POSITIVE_INFINITY;
                            const rb = b.table_rank ?? Number.POSITIVE_INFINITY;
                            if (ra !== rb) return ra - rb;
                            return a.display_name.localeCompare(b.display_name);
                          })
                        : table.players;

                      const hasMatchingPlayer =
                        normalizedSearch.length > 0 &&
                        table.players.some((p) =>
                          p.display_name.toLowerCase().includes(normalizedSearch),
                        );

                      return (
                        <div
                          key={`${activeRoundObj.round_number}-${table.table_number}`}
                          className="card-brutal flex flex-col overflow-hidden"
                          style={{
                            background: hasMatchingPlayer ? '#FFF8E7' : '#FFFFFF',
                          }}
                        >
                          <div
                            className="px-4 py-3 flex items-center justify-between gap-2"
                            style={{ background: '#FAFAF5', borderBottom: 'var(--border)' }}
                          >
                            <span className="pill pill-accent text-xs py-1 px-3">
                              Table {table.table_number}
                            </span>
                            <span
                              className="inline-flex items-center px-2.5 py-0.5 rounded-full font-heading font-bold text-xs"
                              style={{
                                background: table.scored ? '#A8E6CF' : '#FFD166',
                                border: '2px solid #1A1A1A',
                              }}
                            >
                              {table.scored ? 'Scored' : 'Pending'}
                            </span>
                          </div>

                          <div className="p-4 flex-1 flex flex-col">
                            <div className="mb-3">
                              <h3 className="font-heading font-bold text-lg text-[#1A1A1A] leading-snug">
                                {table.game_title}
                              </h3>
                              <span className="text-xs font-heading font-semibold text-[#1A1A1A]/55">
                                Copy {table.copy_number}
                              </span>
                            </div>

                            <ul className="list-none m-0 p-0 divide-y divide-black/10 mt-auto">
                              {orderedPlayers.map((player) => {
                                const isMatch =
                                  normalizedSearch.length > 0 &&
                                  player.display_name.toLowerCase().includes(normalizedSearch);
                                const isWin =
                                  player.is_winner === true ||
                                  (player.table_rank !== null && player.table_rank <= 1.0001);
                                const rankTag = table.scored
                                  ? formatOutcomeTag(
                                      table.scoring_type,
                                      {
                                        tableRank: player.table_rank,
                                        isWinner: player.is_winner,
                                        isTableWin: isWin,
                                        teamLabel: player.team_label,
                                      },
                                      table.players,
                                    )
                                  : null;

                                return (
                                  <li key={player.player_id} className="py-2 first:pt-1 last:pb-0">
                                    <button
                                      type="button"
                                      onClick={() => openPlayer(player.player_id)}
                                      className="w-full text-left flex items-center justify-between gap-2 bg-transparent border-0 px-2 py-1 -mx-2 rounded-lg cursor-pointer hover:bg-[#FFF8E7] transition-colors"
                                      style={isMatch ? { background: '#FFD166' } : undefined}
                                    >
                                      <span className="min-w-0">
                                        <span className="font-heading font-semibold text-sm text-[#1A1A1A] block truncate">
                                          {player.display_name}
                                        </span>
                                        {table.scored && (rankTag || player.raw_vp !== null) && (
                                          <span className="text-xs text-[#1A1A1A]/60 block">
                                            {[
                                              rankTag,
                                              player.raw_vp !== null
                                                ? `${formatScore(player.raw_vp)} VP`
                                                : null,
                                            ]
                                              .filter(Boolean)
                                              .join(' · ')}
                                          </span>
                                        )}
                                      </span>
                                      {table.scored && (
                                        <span className="font-heading font-bold text-sm text-[#1A1A1A] tabular-nums shrink-0 inline-flex items-center gap-0.5">
                                          {formatScore(player.round_score)}
                                          {player.bonus_awarded && (
                                            <span
                                              className="text-[#F47B20]"
                                              title="Breakaway bonus"
                                            >
                                              ★
                                            </span>
                                          )}
                                        </span>
                                      )}
                                    </button>
                                  </li>
                                );
                              })}
                            </ul>
                          </div>
                        </div>
                      );
                    })}
                </div>
              )}
            </>
          )}
        </div>
      )}
    </div>
  );
}
