import { useCallback, useEffect, useMemo, useState } from 'react';
import { Link, useNavigate, useParams, useSearchParams } from 'react-router-dom';
import {
  AlertTriangle,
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
import { NumberInput } from '@/components/NumberInput';
import { EventWhen } from '@/components/EventWhen';
import { TournamentStatusBadge } from '@/components/tournaments/TournamentStatusBadge';
import { TournamentSetupTab } from '@/components/tournaments/TournamentSetupTab';
import { TournamentRoundsTab } from '@/components/tournaments/TournamentRoundsTab';
import { TournamentLeaderboardTab } from '@/components/tournaments/TournamentLeaderboardTab';
import { ApiError, fetchAdmin, showApiError } from '@/lib/api';
import { useRevalidate } from '@/lib/revalidate';
import {
  DEFAULT_TABLETOP_TOUR_CONFIG,
  formatFourPlayerBreakdown,
  TOURNAMENT_FORMAT_META,
  TOURNAMENT_STATUS_META,
} from '@/lib/tournaments';
import { cn } from '@/lib/utils';
import { toast } from 'sonner';
import type { TournamentDetailPayload, TournamentStatus } from '@/lib/types';

type TabKey = 'setup' | 'rounds' | 'leaderboard';

function defaultTabForStatus(status: TournamentStatus): TabKey {
  if (status === 'completed') return 'leaderboard';
  if (status === 'scheduled' || status === 'in_progress') return 'rounds';
  return 'setup';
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
  const [editMinScore, setEditMinScore] = useState<number | null>(
    DEFAULT_TABLETOP_TOUR_CONFIG.min_score,
  );
  const [editMaxScore, setEditMaxScore] = useState<number | null>(
    DEFAULT_TABLETOP_TOUR_CONFIG.max_score,
  );
  const [editBonusMult, setEditBonusMult] = useState<number | null>(
    DEFAULT_TABLETOP_TOUR_CONFIG.bonus_multiplier,
  );
  const [editBonusPts, setEditBonusPts] = useState<number | null>(
    DEFAULT_TABLETOP_TOUR_CONFIG.bonus_points,
  );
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
    return detail ? defaultTabForStatus(detail.tournament.status) : 'setup';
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
    setEditMinScore(t.config.min_score);
    setEditMaxScore(t.config.max_score);
    setEditBonusMult(t.config.bonus_multiplier);
    setEditBonusPts(t.config.bonus_points);
    setSettingsOpen(true);
  }

  const hasScoredTables = useMemo(
    () => Boolean(detail?.rounds.some((r) => r.tables_scored > 0)),
    [detail],
  );

  const scoringConfigChanged = useMemo(() => {
    if (!detail) return false;
    const c = detail.tournament.config;
    return (
      editMinScore !== c.min_score ||
      editMaxScore !== c.max_score ||
      editBonusMult !== c.bonus_multiplier ||
      editBonusPts !== c.bonus_points
    );
  }, [detail, editMinScore, editMaxScore, editBonusMult, editBonusPts]);

  async function saveSettings() {
    if (!detail) return;
    if (!editName.trim()) {
      toast.error('Please enter a tournament name.');
      return;
    }
    const min = editMinScore ?? DEFAULT_TABLETOP_TOUR_CONFIG.min_score;
    const max = editMaxScore ?? DEFAULT_TABLETOP_TOUR_CONFIG.max_score;
    const mult = editBonusMult ?? DEFAULT_TABLETOP_TOUR_CONFIG.bonus_multiplier;
    const pts = editBonusPts ?? DEFAULT_TABLETOP_TOUR_CONFIG.bonus_points;
    if (!(max > min)) {
      toast.error('Max score must be greater than min score.');
      return;
    }
    if (!(mult > 0)) {
      toast.error('Bonus multiplier must be greater than 0.');
      return;
    }
    if (pts < 0) {
      toast.error('Bonus points cannot be negative.');
      return;
    }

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
            config: {
              min_score: min,
              max_score: max,
              bonus_multiplier: mult,
              bonus_points: pts,
            },
          }),
        },
      );
      setDetail(updated);
      setSettingsOpen(false);
      toast.success(
        scoringConfigChanged && hasScoredTables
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
                  {event.venue_name ? ` · ${event.venue_name}` : ''}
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
          <span>Rounds &amp; Tables</span>
          {totalTables > 0 && (
            <span className="text-[11px] rounded-full bg-muted px-1.5 py-0.25 text-muted-foreground">
              {totalTablesScored}/{totalTables}
            </span>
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
        <DialogContent className="sm:max-w-lg max-h-[90vh] overflow-y-auto">
          <DialogHeader>
            <DialogTitle>Tournament settings</DialogTitle>
          </DialogHeader>
          <div className="space-y-4">
            <div>
              <Label htmlFor="settings-name">Name</Label>
              <Input
                id="settings-name"
                value={editName}
                onChange={(e) => setEditName(e.target.value)}
                className="mt-1"
              />
            </div>

            <div>
              <Label>Status</Label>
              <Select
                value={editStatus}
                onValueChange={(v) => setEditStatus(v as TournamentStatus)}
              >
                <SelectTrigger className="w-full mt-1">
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
              <p className="text-xs text-muted-foreground mt-1">
                Mark Completed when all rounds finish, or switch back to In Progress to reopen scoring.
              </p>
            </div>

            <div className="rounded-md border p-3 space-y-2.5">
              <div className="flex items-start gap-2.5">
                <Switch
                  id="settings-public"
                  checked={editPublic}
                  onCheckedChange={setEditPublic}
                  className="mt-0.5"
                />
                <div>
                  <Label htmlFor="settings-public" className="cursor-pointer">
                    Publish on boardgamecompany.in/leaderboard
                  </Label>
                  <p className="text-xs text-muted-foreground mt-0.5">
                    Publishes this tournament’s tables and live standings on boardgamecompany.in/leaderboard (works for Scheduled, In Progress, and Completed tournaments).
                  </p>
                </div>
              </div>
              {tournament.is_public && (
                <div className="flex items-center gap-2 flex-wrap pl-11">
                  <Button asChild variant="outline" size="sm">
                    <a href={publicUrl} target="_blank" rel="noopener noreferrer">
                      <ExternalLink className="h-3.5 w-3.5 mr-1.5" />
                      Open public page
                    </a>
                  </Button>
                  <Button type="button" variant="outline" size="sm" onClick={handleCopyPublicLink}>
                    <Link2 className="h-3.5 w-3.5 mr-1.5" />
                    Copy link
                  </Button>
                </div>
              )}
            </div>

            <div className="rounded-md border p-3 space-y-3">
              <div className="text-sm font-medium">Scoring rules</div>
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <Label htmlFor="settings-max" className="text-xs">
                    1st place (max)
                  </Label>
                  <NumberInput
                    id="settings-max"
                    value={editMaxScore}
                    onChange={setEditMaxScore}
                    className="mt-1"
                  />
                </div>
                <div>
                  <Label htmlFor="settings-min" className="text-xs">
                    Last place (min)
                  </Label>
                  <NumberInput
                    id="settings-min"
                    value={editMinScore}
                    onChange={setEditMinScore}
                    className="mt-1"
                  />
                </div>
                <div>
                  <Label htmlFor="settings-mult" className="text-xs">
                    Bonus threshold (× avg)
                  </Label>
                  <NumberInput
                    id="settings-mult"
                    value={editBonusMult}
                    onChange={setEditBonusMult}
                    className="mt-1"
                  />
                </div>
                <div>
                  <Label htmlFor="settings-bonus" className="text-xs">
                    Bonus points (+)
                  </Label>
                  <NumberInput
                    id="settings-bonus"
                    value={editBonusPts}
                    onChange={setEditBonusPts}
                    className="mt-1"
                  />
                </div>
              </div>
              <div className="text-xs text-muted-foreground">
                4-player preview:{' '}
                <span className="text-foreground font-medium">
                  {formatFourPlayerBreakdown({
                    min_score: editMinScore ?? DEFAULT_TABLETOP_TOUR_CONFIG.min_score,
                    max_score: editMaxScore ?? DEFAULT_TABLETOP_TOUR_CONFIG.max_score,
                    bonus_multiplier:
                      editBonusMult ?? DEFAULT_TABLETOP_TOUR_CONFIG.bonus_multiplier,
                    bonus_points: editBonusPts ?? DEFAULT_TABLETOP_TOUR_CONFIG.bonus_points,
                  })}
                </span>
              </div>
              {hasScoredTables && scoringConfigChanged && (
                <div className="rounded-md bg-amber-50 border border-amber-200 p-2 text-xs text-amber-950 flex items-start gap-2">
                  <AlertTriangle className="h-3.5 w-3.5 text-amber-700 shrink-0 mt-0.5" />
                  <span>
                    Saving new scoring rules will automatically recompute scores for all{' '}
                    {totalTablesScored} already-scored tables and update the leaderboard.
                  </span>
                </div>
              )}
            </div>

            <div>
              <Label htmlFor="settings-notes">Notes (optional)</Label>
              <Textarea
                id="settings-notes"
                rows={3}
                value={editNotes}
                onChange={(e) => setEditNotes(e.target.value)}
                className="mt-1"
              />
            </div>

            {/* Danger zone */}
            <div className="rounded-md border border-destructive/40 p-3 space-y-2">
              <div className="text-sm font-medium text-destructive">Delete tournament</div>
              <p className="text-xs text-muted-foreground">
                Permanently deletes this tournament, its {detail.games.length} selected games,{' '}
                {detail.players.length} roster entries, and all {detail.rounds.length} rounds.
                Event registrations are never touched.
              </p>
              <Button
                type="button"
                variant="destructive"
                size="sm"
                onClick={startDeleteFlow}
                disabled={savingSettings}
              >
                <Trash2 className="h-3.5 w-3.5 mr-1.5" /> Delete tournament
              </Button>
            </div>
          </div>

          <DialogFooter>
            <Button
              variant="ghost"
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
          <div className="text-sm text-muted-foreground space-y-2">
            {forceDeleteRequired ? (
              <p className="text-destructive font-medium">
                This tournament is {TOURNAMENT_STATUS_META[tournament.status].label.toLowerCase()}
                {totalTablesScored > 0
                  ? ` and has ${totalTablesScored} scored table${totalTablesScored === 1 ? '' : 's'}`
                  : ''}
                . All scores and standings will be permanently lost.
              </p>
            ) : (
              <p>
                This removes the tournament, {detail.games.length} selected game
                {detail.games.length === 1 ? '' : 's'}, {detail.players.length} roster entr
                {detail.players.length === 1 ? 'y' : 'ies'}, and {detail.rounds.length} round
                {detail.rounds.length === 1 ? '' : 's'}.
              </p>
            )}
            <p>The linked event and its registrations will remain untouched. This can’t be undone.</p>
          </div>
          <DialogFooter>
            <Button
              variant="ghost"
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
