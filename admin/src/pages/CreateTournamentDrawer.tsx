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
      navigate(`/events/tournaments/${res.tournament.id}?tab=setup`, { replace: true });
    } catch (err) {
      setServerError(err instanceof Error ? err.message : 'Could not create tournament.');
    } finally {
      setSaving(false);
    }
  }

  return (
    <FormDrawer
      open
      size="lg"
      title="New tournament"
      subtitle="Confirmed guests from the event are imported into the roster"
      dirty={dirty}
      saving={saving}
      saveLabel="Create tournament"
      onCancel={() => navigate('/events/tournaments')}
      onSave={save}
      errorCount={showErrors ? errorCount : 0}
      errorMessage={serverError}
    >
      <div className="space-y-6 pb-2">
        <section className="space-y-4">
          <h2 className="fr-lbl">Basics</h2>

          <div className="min-w-0 space-y-1.5">
            <Label className={showErrors && errors.event_id ? 'text-[#991B1B]' : undefined}>
              Event
            </Label>
            {loadingEvents ? (
              <div className="h-11 rounded-xl bg-[#EDE3D3] animate-pulse" />
            ) : (
              <Select value={eventId} onValueChange={handleEventChange}>
                <SelectTrigger className="h-11">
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
              <p className="text-[13px] text-[#991B1B]">{errors.event_id}</p>
            )}
          </div>

          <div className="min-w-0 space-y-1.5">
            <Label
              htmlFor="tournament-name"
              className={showErrors && errors.name ? 'text-[#991B1B]' : undefined}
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
              className="h-11"
            />
            {showErrors && errors.name && (
              <p className="text-[13px] text-[#991B1B]">{errors.name}</p>
            )}
          </div>
        </section>

        <section className="space-y-3 pt-5 border-t border-[#E8DECF]">
          <h2 className="fr-lbl">Format &amp; rules</h2>
          <div
            role="radiogroup"
            aria-label="Tournament format"
            className="grid grid-cols-1 sm:grid-cols-2 gap-2.5"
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
                    'text-left rounded-[12px] border p-3 transition-colors cursor-pointer',
                    selected
                      ? 'border-2 border-[#1A1A1A] bg-[#FBF7F1]'
                      : 'border-[#E8DECF] bg-white hover:bg-[#FBF7F1]',
                  )}
                >
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-[14px] font-semibold text-[#1A1A1A]">{meta.label}</span>
                    <span className="text-[11px] font-semibold rounded-full bg-[#F5EFE5] px-2 py-0.5 text-[#3B362F] shrink-0">
                      {MODE_TAG[meta.schedulingMode]}
                    </span>
                  </div>
                </button>
              );
            })}
          </div>
          <p className="text-[13px] text-[#5E574C] leading-snug">
            {TOURNAMENT_FORMAT_META[format].description}
          </p>

          <TournamentConfigFields
            format={format}
            value={config}
            onChange={setConfig}
            error={showErrors ? errors.config ?? null : null}
          />
        </section>

        <section className="space-y-3 pt-5 border-t border-[#E8DECF]">
          <h2 className="fr-lbl">Initial roster</h2>
          <div className="fr-card p-4 space-y-3">
            <p className="text-[13px] text-[#5E574C] leading-snug">
              Confirmed guests from the event are imported automatically (plus-one seats become separate players you can rename later).
            </p>
            <label className="flex items-start gap-2.5 cursor-pointer">
              <Checkbox
                checked={includeHosts}
                onCheckedChange={(v) => setIncludeHosts(v === true)}
                className="mt-0.5"
              />
              <span className="text-[14px] font-semibold text-[#1A1A1A] leading-snug">
                Include community hosts
                <span className="block text-[13px] font-normal text-[#5E574C] mt-0.5">
                  Add people registered in free host seats to the player roster.
                </span>
              </span>
            </label>
            <label className="flex items-start gap-2.5 cursor-pointer">
              <Checkbox
                checked={includePending}
                onCheckedChange={(v) => setIncludePending(v === true)}
                className="mt-0.5"
              />
              <span className="text-[14px] font-semibold text-[#1A1A1A] leading-snug">
                Include pending bookings
                <span className="block text-[13px] font-normal text-[#5E574C] mt-0.5">
                  Include guests whose payment isn’t marked confirmed yet.
                </span>
              </span>
            </label>
          </div>

          <div className="min-w-0 space-y-1.5 pt-1">
            <Label htmlFor="tournament-notes">Notes (optional)</Label>
            <Textarea
              id="tournament-notes"
              rows={3}
              placeholder="Tie-breaker prizes, schedule notes, or venue details…"
              value={notes}
              onChange={(e) => setNotes(e.target.value)}
            />
          </div>
        </section>
      </div>
    </FormDrawer>
  );
}
