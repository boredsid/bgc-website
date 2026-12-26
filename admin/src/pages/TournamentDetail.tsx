import { useCallback, useEffect, useMemo, useState } from 'react';
import { Link, useNavigate, useParams, useSearchParams } from 'react-router-dom';
import {
  ArrowLeft,
  ExternalLink,
  Globe,
  Link2,
  Settings,
  Trash2,
} from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Textarea } from '@/components/ui/textarea';
import { Switch } from '@/components/ui/switch';
import { Badge } from '@/components/ui/badge';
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
import { EventWhen } from '@/components/EventWhen';
import { TournamentStatusBadge } from '@/components/tournaments/TournamentStatusBadge';
import { TournamentSetupTab } from '@/components/tournaments/TournamentSetupTab';
import { TournamentRoundsTab } from '@/components/tournaments/TournamentRoundsTab';
import { TournamentLeaderboardTab } from '@/components/tournaments/TournamentLeaderboardTab';
import { TournamentConfigFields } from '@/components/tournaments/TournamentConfigFields';
import { ApiError, fetchAdmin, showApiError } from '@/lib/api';
import { useRevalidate } from '@/lib/revalidate';
import {
  defaultConfigForFormat,
  normalizeConfigForFormat,
  TOURNAMENT_FORMAT_META,
  TOURNAMENT_STATUS_META,
  validateConfigForFormat,
} from '@/lib/tournaments';
import { cn } from '@/lib/utils';
import { toast } from 'sonner';
import { eventPlace } from '@/lib/onlineEvent';
import type {
  TournamentConfig,
  TournamentDetailPayload,
  TournamentFormat,
  TournamentStatus,
} from '@/lib/types';

type TabKey = 'setup' | 'rounds' | 'leaderboard';

function defaultTabForStatus(status: TournamentStatus, _format: TournamentFormat): TabKey {
  if (status === 'completed') return 'leaderboard';
  if (status === 'scheduled' || status === 'in_progress') return 'rounds';
  return 'setup';
}

function roundsTabLabel(format: TournamentFormat): string {
  if (format === 'open_play') return 'Games Log';
  if (format === 'knockout') return 'Bracket & Matches';
  return 'Rounds & Tables';
}

export default function TournamentDetail() {
  const { id } = useParams<{ id: string }>();
  const navigate = useNavigate();
  const [searchParams, setSearchParams] = useSearchParams();

  const [detail, setDetail] = useState<TournamentDetailPayload | null>(null);
  const [loading, setLoading] = useState(true);
  const [notFound, setNotFound] = useState(false);

  // Settings dialog state
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [editName, setEditName] = useState('');
  const [editNotes, setEditNotes] = useState('');
  const [editStatus, setEditStatus] = useState<TournamentStatus>('draft');
  const [editPublic, setEditPublic] = useState(false);
  const [editConfig, setEditConfig] = useState<TournamentConfig>(() =>
    defaultConfigForFormat('tabletop_tour'),
  );
  const [settingsError, setSettingsError] = useState<string | null>(null);
  const [savingSettings, setSavingSettings] = useState(false);

  // Delete confirmation dialog state
  const [deleteDialogOpen, setDeleteDialogOpen] = useState(false);
  const [forceDeleteRequired, setForceDeleteRequired] = useState(false);
  const [deleting, setDeleting] = useState(false);

  const load = useCallback(async () => {
    if (!id) return;
    try {
      const res = await fetchAdmin<TournamentDetailPayload>(`/api/admin/tournaments/${id}`);
      setDetail(res);
      setNotFound(false);
    } catch (err) {
      if (err instanceof ApiError && err.status === 404) {
        setNotFound(true);
      } else {
        showApiError(err);
      }
    } finally {
      setLoading(false);
    }
  }, [id]);

  useEffect(() => {
    setLoading(true);
    load();
  }, [load]);

  useRevalidate(() => {
    load();
  });

  const urlTab = searchParams.get('tab');
  const activeTab: TabKey = useMemo(() => {
    if (urlTab === 'setup' || urlTab === 'rounds' || urlTab === 'leaderboard') {
      return urlTab;
    }
    return detail
      ? defaultTabForStatus(detail.tournament.status, detail.tournament.format)
      : 'setup';
  }, [urlTab, detail]);

  function setTab(next: TabKey) {
    const params = new URLSearchParams(searchParams);
    params.set('tab', next);
    setSearchParams(params, { replace: true });
  }

  function openSettings() {
    if (!detail) return;
    const t = detail.tournament;
    setEditName(t.name);
    setEditNotes(t.notes ?? '');
    setEditStatus(t.status);
    setEditPublic(t.is_public);
    setEditConfig(normalizeConfigForFormat(t.format, t.config));
    setSettingsError(null);
    setSettingsOpen(true);
  }

  const hasScoredTables = useMemo(
    () => Boolean(detail?.rounds.some((r) => r.tables_scored > 0)),
    [detail],
  );

  const configChanged = useMemo(() => {
    if (!detail) return false;
    const orig = normalizeConfigForFormat(detail.tournament.format, detail.tournament.config);
    const curr = normalizeConfigForFormat(detail.tournament.format, editConfig);
    return JSON.stringify(orig) !== JSON.stringify(curr);
  }, [detail, editConfig]);

  async function saveSettings() {
    if (!detail) return;
    if (!editName.trim()) {
      toast.error('Please enter a tournament name.');
      return;
    }
    const validated = validateConfigForFormat(detail.tournament.format, editConfig);
    if (!validated.ok) {
      setSettingsError(validated.error);
      toast.error(validated.error);
      return;
    }

    setSettingsError(null);
    setSavingSettings(true);
    try {
      const updated = await fetchAdmin<TournamentDetailPayload>(
        `/api/admin/tournaments/${detail.tournament.id}`,
        {
          method: 'PATCH',
          body: JSON.stringify({
            name: editName.trim(),
            notes: editNotes.trim() || null,
            status: editStatus,
            is_public: editPublic,
            config: validated.config,
          }),
        },
      );
      setDetail(updated);
      setSettingsOpen(false);
      toast.success(
        configChanged && hasScoredTables
          ? 'Settings saved and scores recomputed'
          : 'Tournament settings saved',
      );
    } catch (err) {
      showApiError(err);
    } finally {
      setSavingSettings(false);
    }
  }

  function startDeleteFlow() {
    if (!detail) return;
    const risky =
      detail.tournament.status === 'in_progress' ||
      detail.tournament.status === 'completed' ||
      hasScoredTables;
    setForceDeleteRequired(risky);
    setDeleteDialogOpen(true);
  }

  async function confirmDelete(force: boolean) {
    if (!detail) return;
    setDeleting(true);
    try {
      const qs = force ? '?force=true' : '';
      await fetchAdmin(`/api/admin/tournaments/${detail.tournament.id}${qs}`, {
        method: 'DELETE',
      });
      toast.success(`Deleted “${detail.tournament.name}”`);
      navigate('/tournaments', { replace: true });
    } catch (err) {
      if (err instanceof ApiError && err.status === 409) {
        const data = err.data as { code?: string } | null;
        if (data?.code === 'tournament_has_scores') {
          setForceDeleteRequired(true);
          return;
        }
      }
      showApiError(err);
    } finally {
      setDeleting(false);
    }
  }

  if (loading) {
    return <div className="p-4 text-sm text-muted-foreground">Loading tournament…</div>;
  }

  if (notFound || !detail) {
    return (
      <div className="space-y-3">
        <Link
          to="/tournaments"
          className="inline-flex items-center gap-1.5 text-sm text-muted-foreground hover:text-foreground"
        >
          <ArrowLeft className="h-4 w-4" /> Tournaments
        </Link>
        <div className="rounded-lg border bg-card p-6 text-center space-y-2">
          <h1 className="text-lg font-semibold">Tournament not found</h1>
          <p className="text-sm text-muted-foreground">
            It may have been deleted or the link is incorrect.
          </p>
          <Button asChild variant="outline" size="sm">
            <Link to="/tournaments">Back to Tournaments</Link>
          </Button>
        </div>
      </div>
    );
  }

  const { tournament, event } = detail;
  const totalTablesScored = detail.rounds.reduce((sum, r) => sum + r.tables_scored, 0);
  const totalTables = detail.rounds.reduce((sum, r) => sum + r.tables_total, 0);
  const publicUrl = `https://boardgamecompany.in/leaderboard?tournament=${tournament.id}`;
  const isOpenPlay = tournament.format === 'open_play';

  async function handleCopyPublicLink() {
    try {
      await navigator.clipboard.writeText(publicUrl);
      toast.success('Public leaderboard link copied');
    } catch {
      toast.error('Could not copy to clipboard');
    }
  }

  return (
    <div className="space-y-4">
      {/* Top breadcrumb + Header */}
      <div className="space-y-2">
        <Link
          to="/tournaments"
          className="inline-flex items-center gap-1 text-xs font-medium text-muted-foreground hover:text-foreground"
        >
          <ArrowLeft className="h-3.5 w-3.5" /> Tournaments
        </Link>

        <div className="flex flex-col sm:flex-row sm:items-start justify-between gap-3">
          <div className="space-y-1 min-w-0">
            <div className="flex items-center gap-2 flex-wrap">
              <h1 className="text-2xl font-semibold leading-tight truncate">
                {tournament.name}
              </h1>
              <TournamentStatusBadge status={tournament.status} />
              {tournament.is_public && (
                <a
                  href={publicUrl}
                  target="_blank"
                  rel="noopener noreferrer"
                  title="View on boardgamecompany.in/leaderboard"
                  className="inline-flex items-center gap-1 rounded-full bg-accent/15 text-accent hover:bg-accent/25 transition-colors px-2 py-0.5 text-xs font-medium"
                >
                  <Globe className="h-3 w-3" /> Public
                  <ExternalLink className="h-2.5 w-2.5" />
                </a>
              )}
            </div>
            <div className="text-xs text-muted-foreground flex items-center gap-2 flex-wrap">
              <Badge variant="outline" className="text-[11px] font-normal">
                {TOURNAMENT_FORMAT_META[tournament.format]?.label ?? tournament.format}
              </Badge>
              {event && (
                <span>
                  {event.name} · <EventWhen event={event} />
                  {eventPlace(event) ? ` · ${eventPlace(event)}` : ''}
                </span>
              )}
            </div>
            {tournament.notes && (
              <p className="text-xs text-muted-foreground pt-0.5">{tournament.notes}</p>
            )}
          </div>

          <Button
            variant="outline"
            size="sm"
            onClick={openSettings}
            className="self-start shrink-0"
          >
            <Settings className="h-4 w-4 mr-1.5" /> Settings
          </Button>
        </div>
      </div>

      {/* URL-synced underline tabs (matching GamesList.tsx) */}
      <div role="tablist" className="flex gap-1 border-b">
        <button
          role="tab"
          type="button"
          aria-selected={activeTab === 'setup'}
          onClick={() => setTab('setup')}
          className={cn(
            'px-3 py-2 text-sm border-b-2 -mb-px transition-colors',
            activeTab === 'setup'
              ? 'border-primary font-medium text-foreground'
              : 'border-transparent text-muted-foreground hover:text-foreground',
          )}
        >
          Setup
        </button>
        <button
          role="tab"
          type="button"
          aria-selected={activeTab === 'rounds'}
          onClick={() => setTab('rounds')}
          className={cn(
            'px-3 py-2 text-sm border-b-2 -mb-px transition-colors inline-flex items-center gap-1.5',
            activeTab === 'rounds'
              ? 'border-primary font-medium text-foreground'
              : 'border-transparent text-muted-foreground hover:text-foreground',
          )}
        >
          <span>{roundsTabLabel(tournament.format)}</span>
          {isOpenPlay ? (
            totalTablesScored > 0 && (
              <span className="text-[11px] rounded-full bg-muted px-1.5 py-0.25 text-muted-foreground">
                {totalTablesScored}
              </span>
            )
          ) : (
            totalTables > 0 && (
              <span className="text-[11px] rounded-full bg-muted px-1.5 py-0.25 text-muted-foreground">
                {totalTablesScored}/{totalTables}
              </span>
            )
          )}
        </button>
        <button
          role="tab"
          type="button"
          aria-selected={activeTab === 'leaderboard'}
          onClick={() => setTab('leaderboard')}
          className={cn(
            'px-3 py-2 text-sm border-b-2 -mb-px transition-colors',
            activeTab === 'leaderboard'
              ? 'border-primary font-medium text-foreground'
              : 'border-transparent text-muted-foreground hover:text-foreground',
          )}
        >
          Leaderboard
        </button>
      </div>

      {/* Active tab body */}
      {activeTab === 'setup' && (
        <TournamentSetupTab
          detail={detail}
          onDetailChange={setDetail}
          onRefresh={load}
          onGoToRounds={() => setTab('rounds')}
        />
      )}
      {activeTab === 'rounds' && (
        <TournamentRoundsTab
          detail={detail}
          onDetailChange={setDetail}
          onGoToSetup={() => setTab('setup')}
        />
      )}
      {activeTab === 'leaderboard' && (
        <TournamentLeaderboardTab detail={detail} onDetailChange={setDetail} />
      )}

      {/* Tournament Settings Dialog */}
      <Dialog open={settingsOpen} onOpenChange={setSettingsOpen}>
        <DialogContent className="sm:max-w-[540px] max-h-[90vh] overflow-y-auto">
          <DialogHeader>
            <span className="fr-lbl">Tournament</span>
            <DialogTitle>Tournament settings</DialogTitle>
          </DialogHeader>
          <div className="space-y-4">
            <div className="min-w-0 space-y-1.5">
              <Label htmlFor="settings-name">Name</Label>
              <Input
                id="settings-name"
                value={editName}
                onChange={(e) => setEditName(e.target.value)}
                className="h-11"
              />
            </div>

            <div className="min-w-0 space-y-1.5">
              <Label>Status</Label>
              <Select
                value={editStatus}
                onValueChange={(v) => setEditStatus(v as TournamentStatus)}
              >
                <SelectTrigger className="h-11">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {(Object.keys(TOURNAMENT_STATUS_META) as TournamentStatus[]).map((st) => (
                    <SelectItem key={st} value={st}>
                      {TOURNAMENT_STATUS_META[st].label}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
              <p className="text-[13px] text-[#5E574C] leading-snug">
                {isOpenPlay
                  ? 'Mark Completed when the ladder wraps up, or keep In Progress while logging games.'
                  : 'Mark Completed when all rounds finish, or switch back to In Progress to reopen scoring.'}
              </p>
            </div>

            <div className="fr-card p-4 space-y-3">
              <div className="flex items-start justify-between gap-3">
                <div className="min-w-0 flex-1">
                  <Label htmlFor="settings-public" className="cursor-pointer">
                    Show on boardgamecompany.in/leaderboard
                  </Label>
                  <p className="text-[13px] text-[#5E574C] mt-0.5 leading-snug">
                    Publishes tables and live standings on the website (works for Scheduled, In Progress, and Completed tournaments).
                  </p>
                </div>
                <Switch
                  id="settings-public"
                  checked={editPublic}
                  onCheckedChange={setEditPublic}
                />
              </div>
              {tournament.is_public && (
                <div className="flex items-center gap-2 flex-wrap pt-2 border-t border-[#F0E8DC]">
                  <Button asChild variant="outline" size="sm">
                    <a href={publicUrl} target="_blank" rel="noopener noreferrer">
                      <ExternalLink className="h-3.5 w-3.5" />
                      Open public page
                    </a>
                  </Button>
                  <Button type="button" variant="outline" size="sm" onClick={handleCopyPublicLink}>
                    <Link2 className="h-3.5 w-3.5" />
                    Copy link
                  </Button>
                </div>
              )}
            </div>

            <TournamentConfigFields
              format={tournament.format}
              value={editConfig}
              onChange={(next) => {
                setEditConfig(next);
                setSettingsError(null);
              }}
              error={settingsError}
              defaultRulesOpen={tournament.format === 'tabletop_tour'}
              showRecomputeWarning={hasScoredTables && configChanged}
              scoredTablesCount={totalTablesScored}
            />

            <div className="min-w-0 space-y-1.5">
              <Label htmlFor="settings-notes">Notes (optional)</Label>
              <Textarea
                id="settings-notes"
                rows={3}
                value={editNotes}
                onChange={(e) => setEditNotes(e.target.value)}
              />
            </div>

            {/* Danger zone */}
            <div className="fr-card border-[#E9B4B4] p-4 space-y-2.5">
              <div className="text-[15px] font-semibold text-[#991B1B]">Delete tournament</div>
              <p className="text-[13px] text-[#5E574C] leading-snug">
                Permanently deletes this tournament, its {detail.games.length} selected games,{' '}
                {detail.players.length} roster entries, and all {detail.rounds.length}{' '}
                {isOpenPlay ? 'logged games' : 'rounds'}. Event bookings are never touched.
              </p>
              <Button
                type="button"
                variant="destructive"
                size="sm"
                onClick={startDeleteFlow}
                disabled={savingSettings}
              >
                <Trash2 className="h-3.5 w-3.5" /> Delete tournament
              </Button>
            </div>
          </div>

          <DialogFooter className="gap-2">
            <Button
              variant="outline"
              onClick={() => setSettingsOpen(false)}
              disabled={savingSettings}
            >
              Cancel
            </Button>
            <Button onClick={saveSettings} disabled={savingSettings}>
              {savingSettings ? 'Saving…' : 'Save settings'}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* Delete Tournament Confirmation Dialog */}
      <Dialog
        open={deleteDialogOpen}
        onOpenChange={(o) => {
          if (!o && !deleting) setDeleteDialogOpen(false);
        }}
      >
        <DialogContent>
          <DialogHeader>
            <DialogTitle>
              {forceDeleteRequired
                ? `Force delete “${tournament.name}”?`
                : `Delete “${tournament.name}”?`}
            </DialogTitle>
          </DialogHeader>
          <div className="text-[14px] text-[#5E574C] space-y-2 leading-relaxed">
            {forceDeleteRequired ? (
              <p className="text-[#991B1B] font-semibold">
                This tournament is {TOURNAMENT_STATUS_META[tournament.status].label.toLowerCase()}
                {totalTablesScored > 0
                  ? ` and has ${totalTablesScored} scored ${isOpenPlay ? 'game' : 'table'}${totalTablesScored === 1 ? '' : 's'}`
                  : ''}
                . All scores and standings will be permanently lost.
              </p>
            ) : (
              <p>
                This removes the tournament, {detail.games.length} selected game
                {detail.games.length === 1 ? '' : 's'}, {detail.players.length} roster entr
                {detail.players.length === 1 ? 'y' : 'ies'}, and {detail.rounds.length}{' '}
                {isOpenPlay ? 'logged game' : 'round'}
                {detail.rounds.length === 1 ? '' : 's'}.
              </p>
            )}
            <p>The linked event and its bookings stay untouched. This can’t be undone.</p>
          </div>
          <DialogFooter className="gap-2">
            <Button
              variant="outline"
              onClick={() => setDeleteDialogOpen(false)}
              disabled={deleting}
            >
              Keep tournament
            </Button>
            <Button
              variant="destructive"
              onClick={() => confirmDelete(forceDeleteRequired)}
              disabled={deleting}
            >
              {deleting
                ? 'Deleting…'
                : forceDeleteRequired
                  ? 'Delete permanently'
                  : 'Delete tournament'}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}
