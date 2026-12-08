import { useEffect, useMemo, useState } from 'react';
import { useNavigate, useSearchParams } from 'react-router-dom';
import { ChevronDown, ChevronRight } from 'lucide-react';
import { FormDrawer } from '@/components/FormDrawer';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Textarea } from '@/components/ui/textarea';
import { Checkbox } from '@/components/ui/checkbox';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';
import { NumberInput } from '@/components/NumberInput';
import { fetchAdmin, showApiError } from '@/lib/api';
import {
  DEFAULT_TABLETOP_TOUR_CONFIG,
  formatFourPlayerBreakdown,
  TOURNAMENT_FORMAT_META,
} from '@/lib/tournaments';
import { toast } from 'sonner';
import type { Event, TabletopTourConfig, TournamentBase, TournamentFormat } from '@/lib/types';

export default function CreateTournamentDrawer() {
  const navigate = useNavigate();
  const [searchParams] = useSearchParams();
  const prefillEventId = searchParams.get('event') ?? '';

  const [events, setEvents] = useState<Event[]>([]);
  const [loadingEvents, setLoadingEvents] = useState(true);
  const [eventId, setEventId] = useState(prefillEventId);
  const [name, setName] = useState('');
  const [nameEditedManually, setNameEditedManually] = useState(false);
  const [format, setFormat] = useState<TournamentFormat>('tabletop_tour');
  const [notes, setNotes] = useState('');
  const [includeHosts, setIncludeHosts] = useState(false);
  const [includePending, setIncludePending] = useState(false);

  const [rulesOpen, setRulesOpen] = useState(false);
  const [minScore, setMinScore] = useState<number | null>(DEFAULT_TABLETOP_TOUR_CONFIG.min_score);
  const [maxScore, setMaxScore] = useState<number | null>(DEFAULT_TABLETOP_TOUR_CONFIG.max_score);
  const [bonusMultiplier, setBonusMultiplier] = useState<number | null>(
    DEFAULT_TABLETOP_TOUR_CONFIG.bonus_multiplier,
  );
  const [bonusPoints, setBonusPoints] = useState<number | null>(
    DEFAULT_TABLETOP_TOUR_CONFIG.bonus_points,
  );

  const [saving, setSaving] = useState(false);
  const [showErrors, setShowErrors] = useState(false);
  const [serverError, setServerError] = useState<string | null>(null);

  useEffect(() => {
    fetchAdmin<{ events: Event[] }>('/api/admin/events')
      .then((res) => {
        setEvents(res.events);
        if (prefillEventId) {
          const match = res.events.find((e) => e.id === prefillEventId);
          if (match) {
            setEventId(match.id);
            setName(`${match.name} — ${TOURNAMENT_FORMAT_META.tabletop_tour.label}`);
          }
        }
      })
      .catch(showApiError)
      .finally(() => setLoadingEvents(false));
  }, [prefillEventId]);

  const { upcoming, past } = useMemo(() => {
    const now = Date.now();
    const up = events
      .filter((e) => Date.parse(e.ends_at ?? e.date) >= now)
      .sort((a, b) => Date.parse(a.date) - Date.parse(b.date));
    const pa = events
      .filter((e) => Date.parse(e.ends_at ?? e.date) < now)
      .sort((a, b) => Date.parse(b.date) - Date.parse(a.date));
    return { upcoming: up, past: pa };
  }, [events]);

  function handleEventChange(nextId: string) {
    setEventId(nextId);
    const chosen = events.find((e) => e.id === nextId);
    if (chosen && !nameEditedManually) {
      setName(`${chosen.name} — ${TOURNAMENT_FORMAT_META[format].label}`);
    }
  }

  const configDraft: Partial<TabletopTourConfig> = useMemo(
    () => ({
      min_score: minScore ?? DEFAULT_TABLETOP_TOUR_CONFIG.min_score,
      max_score: maxScore ?? DEFAULT_TABLETOP_TOUR_CONFIG.max_score,
      bonus_multiplier: bonusMultiplier ?? DEFAULT_TABLETOP_TOUR_CONFIG.bonus_multiplier,
      bonus_points: bonusPoints ?? DEFAULT_TABLETOP_TOUR_CONFIG.bonus_points,
    }),
    [minScore, maxScore, bonusMultiplier, bonusPoints],
  );

  const errors = useMemo(() => {
    const errs: Record<string, string> = {};
    if (!eventId) errs.event_id = 'Please pick the event this tournament belongs to.';
    if (!name.trim()) errs.name = 'Please enter a tournament name.';
    const min = minScore ?? DEFAULT_TABLETOP_TOUR_CONFIG.min_score;
    const max = maxScore ?? DEFAULT_TABLETOP_TOUR_CONFIG.max_score;
    const mult = bonusMultiplier ?? DEFAULT_TABLETOP_TOUR_CONFIG.bonus_multiplier;
    const bonus = bonusPoints ?? DEFAULT_TABLETOP_TOUR_CONFIG.bonus_points;
    if (!(max > min)) errs.scoring = 'Max score must be greater than min score.';
    else if (!(mult > 0)) errs.scoring = 'Bonus multiplier must be greater than 0.';
    else if (bonus < 0) errs.scoring = 'Bonus points cannot be negative.';
    return errs;
  }, [eventId, name, minScore, maxScore, bonusMultiplier, bonusPoints]);

  const errorCount = Object.keys(errors).length;

  const dirty =
    Boolean(eventId && eventId !== prefillEventId) ||
    nameEditedManually ||
    notes.trim().length > 0 ||
    includeHosts ||
    includePending ||
    minScore !== DEFAULT_TABLETOP_TOUR_CONFIG.min_score ||
    maxScore !== DEFAULT_TABLETOP_TOUR_CONFIG.max_score ||
    bonusMultiplier !== DEFAULT_TABLETOP_TOUR_CONFIG.bonus_multiplier ||
    bonusPoints !== DEFAULT_TABLETOP_TOUR_CONFIG.bonus_points;

  async function save() {
    setShowErrors(true);
    if (errorCount > 0) {
      if (errors.scoring) setRulesOpen(true);
      return;
    }

    setSaving(true);
    setServerError(null);
    try {
      const res = await fetchAdmin<{
        tournament: TournamentBase;
        imported_players: number;
      }>('/api/admin/tournaments', {
        method: 'POST',
        body: JSON.stringify({
          event_id: eventId,
          name: name.trim(),
          format,
          config: {
            min_score: minScore ?? DEFAULT_TABLETOP_TOUR_CONFIG.min_score,
            max_score: maxScore ?? DEFAULT_TABLETOP_TOUR_CONFIG.max_score,
            bonus_multiplier: bonusMultiplier ?? DEFAULT_TABLETOP_TOUR_CONFIG.bonus_multiplier,
            bonus_points: bonusPoints ?? DEFAULT_TABLETOP_TOUR_CONFIG.bonus_points,
          },
          notes: notes.trim() || null,
          include_hosts: includeHosts,
          include_pending: includePending,
        }),
      });
      const n = res.imported_players ?? 0;
      toast.success(
        `Tournament created with ${n} player${n === 1 ? '' : 's'} imported`,
      );
      navigate(`/tournaments/${res.tournament.id}?tab=setup`, { replace: true });
    } catch (err) {
      setServerError(err instanceof Error ? err.message : 'Could not create tournament.');
    } finally {
      setSaving(false);
    }
  }

  return (
    <FormDrawer
      open
      title="New tournament"
      dirty={dirty}
      saving={saving}
      onCancel={() => navigate('/tournaments')}
      onSave={save}
      errorCount={showErrors ? errorCount : 0}
      errorMessage={serverError}
    >
      <div>
        <Label className={showErrors && errors.event_id ? 'text-destructive' : undefined}>
          Event
        </Label>
        {loadingEvents ? (
          <p className="text-xs text-muted-foreground mt-1">Loading events…</p>
        ) : (
          <Select value={eventId} onValueChange={handleEventChange}>
            <SelectTrigger className="w-full mt-1">
              <SelectValue placeholder="Pick an event" />
            </SelectTrigger>
            <SelectContent>
              {upcoming.map((e) => (
                <SelectItem key={e.id} value={e.id}>
                  {e.name}
                </SelectItem>
              ))}
              {past.length > 0 && (
                <SelectItem value="__sep" disabled>
                  ── past events ──
                </SelectItem>
              )}
              {past.map((e) => (
                <SelectItem key={e.id} value={e.id}>
                  {e.name} (past)
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        )}
        {showErrors && errors.event_id && (
          <p className="text-xs text-destructive mt-1">{errors.event_id}</p>
        )}
      </div>

      <div>
        <Label
          htmlFor="tournament-name"
          className={showErrors && errors.name ? 'text-destructive' : undefined}
        >
          Tournament name
        </Label>
        <Input
          id="tournament-name"
          value={name}
          onChange={(e) => {
            setName(e.target.value);
            setNameEditedManually(true);
          }}
          placeholder="e.g. Sunday Meetup — Tabletop Tour"
          className="mt-1"
        />
        {showErrors && errors.name && (
          <p className="text-xs text-destructive mt-1">{errors.name}</p>
        )}
      </div>

      <div>
        <Label>Format</Label>
        <Select
          value={format}
          onValueChange={(v) => setFormat(v as TournamentFormat)}
        >
          <SelectTrigger className="w-full mt-1">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            {(Object.keys(TOURNAMENT_FORMAT_META) as TournamentFormat[]).map((key) => (
              <SelectItem key={key} value={key}>
                {TOURNAMENT_FORMAT_META[key].label}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
        <p className="text-xs text-muted-foreground mt-1">
          {TOURNAMENT_FORMAT_META[format].description}
        </p>
      </div>

      <div className="rounded-md border bg-card">
        <button
          type="button"
          onClick={() => setRulesOpen((o) => !o)}
          className="w-full flex items-center justify-between px-3 py-2.5 text-sm font-medium text-left hover:bg-muted/40 rounded-md"
          aria-expanded={rulesOpen}
        >
          <span className="flex items-center gap-1.5">
            {rulesOpen ? (
              <ChevronDown className="h-4 w-4 text-muted-foreground" />
            ) : (
              <ChevronRight className="h-4 w-4 text-muted-foreground" />
            )}
            Scoring rules
          </span>
          <span className="text-xs font-normal text-muted-foreground">
            {minScore ?? 20}–{maxScore ?? 80} pts · +{bonusPoints ?? 10} at {bonusMultiplier ?? 1.5}×
          </span>
        </button>

        <div className="px-3 pb-2.5 text-xs text-muted-foreground border-t pt-2 bg-muted/20">
          4-player table preview: <span className="text-foreground font-medium">{formatFourPlayerBreakdown(configDraft)}</span>
        </div>

        {rulesOpen && (
          <div className="px-3 pb-3 pt-2 border-t space-y-3">
            <div className="grid grid-cols-2 gap-3">
              <div>
                <Label htmlFor="cfg-max-score" className="text-xs">
                  1st place points (max)
                </Label>
                <NumberInput
                  id="cfg-max-score"
                  value={maxScore}
                  onChange={setMaxScore}
                  className="mt-1"
                />
              </div>
              <div>
                <Label htmlFor="cfg-min-score" className="text-xs">
                  Last place points (min)
                </Label>
                <NumberInput
                  id="cfg-min-score"
                  value={minScore}
                  onChange={setMinScore}
                  className="mt-1"
                />
              </div>
              <div>
                <Label htmlFor="cfg-bonus-mult" className="text-xs">
                  Bonus threshold (× table avg)
                </Label>
                <NumberInput
                  id="cfg-bonus-mult"
                  value={bonusMultiplier}
                  onChange={setBonusMultiplier}
                  className="mt-1"
                />
              </div>
              <div>
                <Label htmlFor="cfg-bonus-pts" className="text-xs">
                  Bonus points (+)
                </Label>
                <NumberInput
                  id="cfg-bonus-pts"
                  value={bonusPoints}
                  onChange={setBonusPoints}
                  className="mt-1"
                />
              </div>
            </div>
            {showErrors && errors.scoring && (
              <p className="text-xs text-destructive">{errors.scoring}</p>
            )}
          </div>
        )}
      </div>

      <div className="rounded-md border p-3 space-y-2.5">
        <div className="text-sm font-medium">Initial roster import</div>
        <p className="text-xs text-muted-foreground">
          Confirmed attendees from the selected event are imported automatically (plus-one seats are added as separate players you can rename later).
        </p>
        <label className="flex items-start gap-2.5 cursor-pointer">
          <Checkbox
            checked={includeHosts}
            onCheckedChange={(v) => setIncludeHosts(v === true)}
            className="mt-0.5"
          />
          <span className="text-sm leading-tight">
            Include community hosts
            <span className="block text-xs text-muted-foreground">
              Add people registered in free community host seats to the player roster.
            </span>
          </span>
        </label>
        <label className="flex items-start gap-2.5 cursor-pointer">
          <Checkbox
            checked={includePending}
            onCheckedChange={(v) => setIncludePending(v === true)}
            className="mt-0.5"
          />
          <span className="text-sm leading-tight">
            Include pending registrations
            <span className="block text-xs text-muted-foreground">
              Include attendees whose payment isn’t marked confirmed yet.
            </span>
          </span>
        </label>
      </div>

      <div>
        <Label htmlFor="tournament-notes">Notes (optional)</Label>
        <Textarea
          id="tournament-notes"
          rows={3}
          placeholder="Tie-breaker prizes, schedule notes, or venue details…"
          value={notes}
          onChange={(e) => setNotes(e.target.value)}
          className="mt-1"
        />
      </div>
    </FormDrawer>
  );
}
