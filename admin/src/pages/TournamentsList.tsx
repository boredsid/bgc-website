import { useCallback, useEffect, useMemo, useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { Copy, Globe, Plus, Search, Trophy } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { EventWhen } from '@/components/EventWhen';
import { TournamentStatusBadge } from '@/components/tournaments/TournamentStatusBadge';
import { DateStub, FilterPills, PageHeader, StatusChip } from '@/components/fr';
import { fetchAdmin, showApiError } from '@/lib/api';
import { useRevalidate } from '@/lib/revalidate';
import { TOURNAMENT_FORMAT_META } from '@/lib/tournaments';
import type { TournamentListItem } from '@/lib/types';
import { toast } from 'sonner';

type StatusFilter = 'all' | 'active' | 'completed' | 'draft';

const STATUS_FILTERS: Array<{ value: StatusFilter; label: string }> = [
  { value: 'all', label: 'All' },
  { value: 'active', label: 'Active' },
  { value: 'completed', label: 'Completed' },
  { value: 'draft', label: 'Draft' },
];

function formatRoundsProgress(t: TournamentListItem): string {
  if (t.format === 'open_play') {
    return `${t.tables_scored} ${t.tables_scored === 1 ? 'game' : 'games'} logged`;
  }
  if (t.rounds_total <= 0) {
    return t.game_count > 0 ? `${t.game_count} game${t.game_count === 1 ? '' : 's'} · unscheduled` : 'Not scheduled';
  }
  return `${t.rounds_completed} / ${t.rounds_total} rounds`;
}

export default function TournamentsList() {
  const [tournaments, setTournaments] = useState<TournamentListItem[]>([]);
  const [loading, setLoading] = useState(true);
  const [statusFilter, setStatusFilter] = useState<StatusFilter>('all');
  const [search, setSearch] = useState('');
  const navigate = useNavigate();

  const load = useCallback(() => {
    setLoading(true);
    fetchAdmin<{ tournaments: TournamentListItem[] }>('/api/admin/tournaments')
      .then((res) => setTournaments(res.tournaments))
      .catch(showApiError)
      .finally(() => setLoading(false));
  }, []);

  useEffect(() => { load(); }, [load]);
  useRevalidate(load);

  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase();
    return tournaments.filter((t) => {
      if (statusFilter === 'active' && t.status !== 'scheduled' && t.status !== 'in_progress') return false;
      if (statusFilter === 'completed' && t.status !== 'completed') return false;
      if (statusFilter === 'draft' && t.status !== 'draft') return false;
      if (q) {
        const hay = `${t.name} ${t.event?.name ?? ''}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });
  }, [tournaments, statusFilter, search]);

  const running = filtered.filter((t) => t.status === 'in_progress' || t.status === 'scheduled');
  const other = filtered.filter((t) => t.status !== 'in_progress' && t.status !== 'scheduled');

  async function copyLeaderboardUrl() {
    try {
      await navigator.clipboard.writeText('https://boardgamecompany.in/leaderboard');
      toast.success('Public leaderboard link copied');
    } catch {
      toast.error('Could not copy link');
    }
  }

  return (
    <div className="space-y-5">
      <PageHeader
        room="Events"
        back={{ to: '/events', label: 'Events' }}
        title="Tournaments"
        subtitle="Rounds, table scores, and live public leaderboards."
        actions={
          <Button asChild>
            <Link to="/tournaments/new">
              <Plus className="h-4 w-4" />
              New tournament
            </Link>
          </Button>
        }
      />

      {/* Search + filter pills */}
      <div className="flex flex-col sm:flex-row sm:items-center gap-3">
        <label className="sm:w-[260px] min-h-[44px] lg:min-h-[40px] flex items-center gap-2 px-3 rounded-[10px] border border-[#E3D8C6] bg-white text-[#5E574C]">
          <Search className="h-4 w-4 shrink-0" />
          <input
            type="search"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="Search tournaments"
            aria-label="Search tournaments"
            className="flex-1 min-w-0 bg-transparent text-[15px] text-[#1A1A1A] outline-none placeholder:text-[#5E574C]"
          />
        </label>
        <FilterPills<StatusFilter>
          value={statusFilter}
          onChange={setStatusFilter}
          options={STATUS_FILTERS}
        />
      </div>

      {loading ? (
        <div className="h-48 fr-card animate-pulse" />
      ) : filtered.length === 0 ? (
        <div className="fr-card p-8 text-center space-y-2">
          <Trophy className="h-8 w-8 mx-auto text-[#5E574C]" />
          <p className="text-[16px] font-semibold">No tournaments here yet.</p>
          <p className="text-[14px] text-[#5E574C]">Create one attached to any event to run rounds and publish live standings.</p>
        </div>
      ) : (
        <>
          {/* Mobile card sections (FR-Tournaments-phone) */}
          <div className="lg:hidden space-y-5">
            {running.length > 0 && (
              <section className="space-y-2.5">
                <h2 className="sg text-[22px] font-bold">Running</h2>
                <div className="space-y-2.5">
                  {running.map((t) => (
                    <Link key={t.id} to={`/tournaments/${t.id}`} className="fr-card p-4 block space-y-2.5">
                      <div className="flex items-center gap-3">
                        {t.event?.date && <DateStub iso={t.event.date} dark size="sm" />}
                        <div className="flex-1 min-w-0">
                          <div className="sg text-[20px] font-bold leading-snug truncate">{t.name}</div>
                          <div className="text-[14px] text-[#5E574C] truncate">
                            {TOURNAMENT_FORMAT_META[t.format]?.label ?? t.format} · {t.game_count} games · {t.active_player_count} players
                          </div>
                        </div>
                      </div>
                      <div className="flex items-center justify-between gap-2 pt-1 border-t border-[#F0E8DC] text-[14px]">
                        <span>
                          {formatRoundsProgress(t)}
                          {t.format !== 'open_play' && t.tables_total > 0 ? ` · ${t.tables_scored} of ${t.tables_total} tables` : ''}
                        </span>
                        <div className="flex items-center gap-1.5">
                          {t.is_public && <StatusChip tone="teal"><Globe className="h-3 w-3" /> Public</StatusChip>}
                          <TournamentStatusBadge status={t.status} />
                        </div>
                      </div>
                    </Link>
                  ))}
                </div>
              </section>
            )}

            {other.length > 0 && (
              <section className="space-y-2.5">
                <h2 className="sg text-[22px] font-bold">{running.length > 0 ? 'Other tournaments' : 'Tournaments'}</h2>
                <div className="space-y-2.5">
                  {other.map((t) => (
                    <Link key={t.id} to={`/tournaments/${t.id}`} className="fr-card p-4 block space-y-2">
                      <div className="flex items-center gap-3">
                        {t.event?.date && <DateStub iso={t.event.date} size="sm" />}
                        <div className="flex-1 min-w-0">
                          <div className="sg text-[20px] font-bold leading-snug truncate">{t.name}</div>
                          <div className="text-[14px] text-[#5E574C] truncate">
                            {TOURNAMENT_FORMAT_META[t.format]?.label ?? t.format} · {t.active_player_count} players
                          </div>
                        </div>
                      </div>
                      <div className="flex items-center justify-between gap-2 pt-1 border-t border-[#F0E8DC] text-[14px]">
                        <span className="text-[#5E574C]">{formatRoundsProgress(t)}</span>
                        <div className="flex items-center gap-1.5">
                          {t.is_public ? (
                            <StatusChip tone="teal"><Globe className="h-3 w-3" /> Public</StatusChip>
                          ) : (
                            <StatusChip tone="neutral">Hidden</StatusChip>
                          )}
                          <TournamentStatusBadge status={t.status} />
                        </div>
                      </div>
                    </Link>
                  ))}
                </div>
              </section>
            )}
          </div>

          {/* Desktop table */}
          <div className="hidden lg:block overflow-x-auto">
            <table className="fr-tbl text-[15px]">
              <thead>
                <tr>
                  <th className="w-[28%]">Tournament</th>
                  <th className="w-[24%]">Event</th>
                  <th className="w-[16%]">Format</th>
                  <th className="w-[10%]">Players</th>
                  <th className="w-[12%]">Progress</th>
                  <th className="w-[10%]">Status</th>
                </tr>
              </thead>
              <tbody>
                {filtered.map((t) => (
                  <tr
                    key={t.id}
                    onClick={() => navigate(`/tournaments/${t.id}`)}
                    className="hover:bg-[#FBF7F1] cursor-pointer"
                  >
                    <td>
                      <div className="flex items-center gap-2 min-w-0">
                        <span className="font-semibold truncate">{t.name}</span>
                        {t.is_public && (
                          <StatusChip tone="teal">
                            <Globe className="h-3 w-3" /> Public
                          </StatusChip>
                        )}
                      </div>
                    </td>
                    <td>
                      {t.event ? (
                        <div>
                          <div className="font-medium truncate">{t.event.name}</div>
                          <div className="text-[13px] text-[#5E574C]">
                            <EventWhen event={t.event} />
                          </div>
                        </div>
                      ) : (
                        <span className="text-[#5E574C]">—</span>
                      )}
                    </td>
                    <td>
                      <StatusChip tone="neutral">
                        {TOURNAMENT_FORMAT_META[t.format]?.label ?? t.format}
                      </StatusChip>
                    </td>
                    <td className="sg font-semibold">{t.active_player_count}</td>
                    <td>
                      <div>{formatRoundsProgress(t)}</div>
                      {t.format !== 'open_play' && t.tables_total > 0 && (
                        <div className="text-[13px] text-[#5E574C]">
                          {t.tables_scored}/{t.tables_total} tables
                        </div>
                      )}
                    </td>
                    <td>
                      <TournamentStatusBadge status={t.status} />
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </>
      )}

      {/* Public leaderboard card (FR-Tournaments-phone) */}
      <div className="fr-card p-4 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
        <div className="min-w-0">
          <div className="font-semibold text-[16px]">Public leaderboard</div>
          <div className="text-[14px] text-[#5E574C] break-words">
            Live at boardgamecompany.in/leaderboard
          </div>
        </div>
        <Button
          type="button"
          variant="outline"
          onClick={copyLeaderboardUrl}
          aria-label="Copy leaderboard link"
          className="shrink-0 self-start sm:self-center"
        >
          <Copy className="h-4 w-4" />
          Copy link
        </Button>
      </div>
    </div>
  );
}
