import { useEffect, useMemo, useState } from 'react';
import { useNavigate, useSearchParams } from 'react-router-dom';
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
import { TournamentConfigFields } from '@/components/tournaments/TournamentConfigFields';
import { fetchAdmin, showApiError } from '@/lib/api';
import {
  defaultConfigForFormat,
  TOURNAMENT_FORMAT_META,
  TOURNAMENT_FORMAT_ORDER,
  validateConfigForFormat,
} from '@/lib/tournaments';
import { cn } from '@/lib/utils';
import { toast } from 'sonner';
import type {
  Event,
  SchedulingMode,
  TournamentBase,
  TournamentConfig,
  TournamentFormat,
} from '@/lib/types';

const MODE_TAG: Record<SchedulingMode, string> = {
  upfront: 'Full schedule',
  round_by_round: 'Round by round',
  ad_hoc: 'Log on the fly',
};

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
  const [config, setConfig] = useState<TournamentConfig>(() =>
    defaultConfigForFormat('tabletop_tour'),
  );
  const [notes, setNotes] = useState('');
  const [includeHosts, setIncludeHosts] = useState(false);
  const [includePending, setIncludePending] = useState(false);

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

  function handleFormatChange(nextFormat: TournamentFormat) {
    setFormat(nextFormat);
    setConfig(defaultConfigForFormat(nextFormat));
    const chosen = events.find((e) => e.id === eventId);
    if (chosen && !nameEditedManually) {
      setName(`${chosen.name} — ${TOURNAMENT_FORMAT_META[nextFormat].label}`);
    }
  }

  const configValidation = useMemo(
    () => validateConfigForFormat(format, config),
    [format, config],
  );

  const errors = useMemo(() => {
    const errs: Record<string, string> = {};
    if (!eventId) errs.event_id = 'Please pick the event this tournament belongs to.';
    if (!name.trim()) errs.name = 'Please enter a tournament name.';
    if (!configValidation.ok) errs.config = configValidation.error;
    return errs;
  }, [eventId, name, configValidation]);

  const errorCount = Object.keys(errors).length;

  const dirty = useMemo(() => {
    const defaultCfg = defaultConfigForFormat(format);
    return (
      Boolean(eventId && eventId !== prefillEventId) ||
      nameEditedManually ||
      format !== 'tabletop_tour' ||
      notes.trim().length > 0 ||
      includeHosts ||
      includePending ||
      JSON.stringify(config) !== JSON.stringify(defaultCfg)
    );
  }, [eventId, prefillEventId, nameEditedManually, format, notes, includeHosts, includePending, config]);

  async function save() {
    setShowErrors(true);
    if (errorCount > 0 || !configValidation.ok) {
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
          config: configValidation.config,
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
          placeholder={`e.g. Sunday Meetup — ${TOURNAMENT_FORMAT_META[format].label}`}
          className="mt-1"
        />
        {showErrors && errors.name && (
          <p className="text-xs text-destructive mt-1">{errors.name}</p>
        )}
      </div>

      <div className="space-y-2">
        <Label>Format</Label>
        <div
          role="radiogroup"
          aria-label="Tournament format"
          className="grid grid-cols-1 sm:grid-cols-2 gap-2"
        >
          {TOURNAMENT_FORMAT_ORDER.map((key) => {
            const meta = TOURNAMENT_FORMAT_META[key];
            const selected = format === key;
            return (
              <button
                key={key}
                type="button"
                role="radio"
                aria-checked={selected}
                onClick={() => handleFormatChange(key)}
                className={cn(
                  'text-left rounded-lg border p-2.5 transition-all',
                  selected
                    ? 'border-primary bg-primary/8 ring-1 ring-primary'
                    : 'bg-card hover:bg-muted/50 border-border',
                )}
              >
                <div className="flex items-center justify-between gap-2">
                  <span className="text-sm font-medium">{meta.label}</span>
                  <span className="text-[10px] rounded-full bg-muted px-2 py-0.5 text-muted-foreground shrink-0">
                    {MODE_TAG[meta.schedulingMode]}
                  </span>
                </div>
              </button>
            );
          })}
        </div>
        <p className="text-xs text-muted-foreground">
          {TOURNAMENT_FORMAT_META[format].description}
        </p>
      </div>

      <TournamentConfigFields
        format={format}
        value={config}
        onChange={setConfig}
        error={showErrors ? errors.config ?? null : null}
      />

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
