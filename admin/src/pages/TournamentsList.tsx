import { useCallback, useEffect, useMemo, useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { Globe, Plus, Trophy } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Badge } from '@/components/ui/badge';
import DataTable, { type Column } from '@/components/DataTable';
import MobileCardList, { type CardField } from '@/components/MobileCardList';
import { EventWhen } from '@/components/EventWhen';
import { TournamentStatusBadge } from '@/components/tournaments/TournamentStatusBadge';
import { fetchAdmin, showApiError } from '@/lib/api';
import { useRevalidate } from '@/lib/revalidate';
import { TOURNAMENT_FORMAT_META } from '@/lib/tournaments';
import { cn } from '@/lib/utils';
import type { TournamentListItem } from '@/lib/types';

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

  useEffect(() => {
    load();
  }, [load]);

  useRevalidate(load);

  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase();
    return tournaments.filter((t) => {
      if (statusFilter === 'active' && t.status !== 'scheduled' && t.status !== 'in_progress') {
        return false;
      }
      if (statusFilter === 'completed' && t.status !== 'completed') {
        return false;
      }
      if (statusFilter === 'draft' && t.status !== 'draft') {
        return false;
      }
      if (q) {
        const hay = `${t.name} ${t.event?.name ?? ''}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });
  }, [tournaments, statusFilter, search]);

  const columns: Column<TournamentListItem>[] = [
    {
      key: 'name',
      header: 'Tournament',
      render: (t) => (
        <div className="flex items-center gap-2 min-w-0">
          <span className="font-medium truncate">{t.name}</span>
          {t.is_public && (
            <span
              className="inline-flex items-center gap-1 rounded-full bg-accent/15 text-accent px-1.5 py-0.5 text-[11px] font-medium shrink-0"
              title="Ready for public leaderboard"
            >
              <Globe className="h-3 w-3" /> Public
            </span>
          )}
        </div>
      ),
      sortable: true,
      sortValue: (t) => t.name.toLowerCase(),
    },
    {
      key: 'event',
      header: 'Event',
      render: (t) =>
        t.event ? (
          <div className="min-w-0">
            <div className="truncate">{t.event.name}</div>
            <div className="text-xs text-muted-foreground">
              <EventWhen event={t.event} />
            </div>
          </div>
        ) : (
          '—'
        ),
      sortable: true,
      sortValue: (t) => t.event?.date ?? '',
    },
    {
      key: 'format',
      header: 'Format',
      render: (t) => (
        <Badge variant="outline" className="font-normal">
          {TOURNAMENT_FORMAT_META[t.format]?.label ?? t.format}
        </Badge>
      ),
    },
    {
      key: 'players',
      header: 'Players',
      render: (t) => t.active_player_count,
      sortable: true,
      sortValue: (t) => t.active_player_count,
    },
    {
      key: 'progress',
      header: 'Progress',
      render: (t) => (
        <div>
          <div className="text-sm">{formatRoundsProgress(t)}</div>
          {t.format !== 'open_play' && t.tables_total > 0 && (
            <div className="text-xs text-muted-foreground">
              {t.tables_scored}/{t.tables_total} tables scored
            </div>
          )}
        </div>
      ),
    },
    {
      key: 'status',
      header: 'Status',
      render: (t) => <TournamentStatusBadge status={t.status} />,
      sortable: true,
      sortValue: (t) => t.status,
    },
  ];

  const fields: CardField<TournamentListItem>[] = [
    {
      key: 'name',
      primary: true,
      render: (t) => (
        <span className="inline-flex items-center gap-1.5">
          <span>{t.name}</span>
          {t.is_public && (
            <Globe className="h-3.5 w-3.5 text-accent shrink-0" aria-label="Public leaderboard" />
          )}
        </span>
      ),
    },
    {
      key: 'event',
      render: (t) =>
        t.event ? (
          <span>
            {t.event.name} · <EventWhen event={t.event} />
          </span>
        ) : (
          '—'
        ),
    },
    {
      key: 'meta',
      render: (t) =>
        `${TOURNAMENT_FORMAT_META[t.format]?.label ?? t.format} · ${t.active_player_count} player${t.active_player_count === 1 ? '' : 's'} · ${formatRoundsProgress(t)}`,
    },
  ];

  return (
    <div>
      <div className="flex items-center justify-between mb-4">
        <div className="flex items-center gap-2">
          <Trophy className="h-5 w-5 text-primary" />
          <h1 className="text-2xl font-semibold">Tournaments</h1>
        </div>
        <Button asChild className="hidden md:inline-flex">
          <Link to="/tournaments/new">New tournament</Link>
        </Button>
      </div>

      <div className="flex flex-col sm:flex-row sm:items-center gap-2 mb-4">
        <div className="flex items-center gap-1.5 flex-wrap" role="group" aria-label="Filter by status">
          {STATUS_FILTERS.map((f) => (
            <button
              key={f.value}
              type="button"
              onClick={() => setStatusFilter(f.value)}
              aria-pressed={statusFilter === f.value}
              className={cn(
                'px-3 py-1.5 rounded-full text-xs font-medium transition-colors border',
                statusFilter === f.value
                  ? 'bg-primary text-primary-foreground border-primary'
                  : 'bg-card text-foreground border-border hover:bg-muted',
              )}
            >
              {f.label}
            </button>
          ))}
        </div>
        <Input
          placeholder="Search tournament or event…"
          value={search}
          onChange={(e) => setSearch(e.target.value)}
          className="sm:max-w-xs sm:ml-auto"
          aria-label="Search tournaments"
        />
      </div>

      {loading ? (
        <p className="text-sm text-muted-foreground">Loading…</p>
      ) : (
        <>
          <div className="md:hidden">
            <MobileCardList
              rows={filtered}
              fields={fields}
              rowKey={(t) => t.id}
              onRowClick={(t) => navigate(`/tournaments/${t.id}`)}
              emptyMessage={
                tournaments.length === 0
                  ? 'No tournaments yet. Create your first one!'
                  : 'No tournaments match these filters.'
              }
              trailing={(t) => <TournamentStatusBadge status={t.status} />}
            />
          </div>
          <div className="hidden md:block">
            <DataTable
              rows={filtered}
              columns={columns}
              rowKey={(t) => t.id}
              onRowClick={(t) => navigate(`/tournaments/${t.id}`)}
              emptyMessage={
                tournaments.length === 0
                  ? 'No tournaments yet. Create your first one!'
                  : 'No tournaments match these filters.'
              }
            />
          </div>
        </>
      )}

      <Link
        to="/tournaments/new"
        className="md:hidden fixed right-4 bottom-20 z-30 h-14 w-14 rounded-full bg-primary text-primary-foreground shadow-lg flex items-center justify-center"
        style={{ bottom: 'calc(5rem + env(safe-area-inset-bottom))' }}
        aria-label="New tournament"
      >
        <Plus className="h-6 w-6" />
      </Link>
    </div>
  );
}
