import { useEffect, useMemo, useState } from 'react';
import { Link, useNavigate, useParams, useSearchParams } from 'react-router-dom';
import { Trophy } from 'lucide-react';
import { Input } from '@/components/ui/input';
import { Textarea } from '@/components/ui/textarea';
import { Label } from '@/components/ui/label';
import { Switch } from '@/components/ui/switch';
import { FormDrawer } from '@/components/FormDrawer';
import { NumberInput } from '@/components/NumberInput';
import { DateTimePicker } from '@/components/DateTimePicker';
import CustomQuestionsEditor from '@/components/CustomQuestionsEditor';
import { TournamentStatusBadge } from '@/components/tournaments/TournamentStatusBadge';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { fetchAdmin, showApiError } from '@/lib/api';
import { validateEvent, type ValidationErrors } from '@/lib/validation';
import { addIstDays, addIstHours, istMidnight } from '@/lib/ist';
import { TOURNAMENT_FORMAT_META } from '@/lib/tournaments';
import { toast } from 'sonner';
import type { Event, CustomQuestion, EventDeletability, TournamentListItem } from '@/lib/types';

interface Props { mode: 'create' | 'edit' }

/** Sensible first guess when an admin turns the end on: next day, or +3 hours. */
function defaultEnd(startIso: string | null | undefined, allDay: boolean): string {
  const from = startIso && !Number.isNaN(Date.parse(startIso)) ? startIso : new Date().toISOString();
  return allDay ? istMidnight(addIstDays(from, 1)) : addIstHours(from, 3);
}

const empty: Partial<Event> = {
  name: '', description: '', date: '', end_date: null, is_all_day: false,
  venue_name: '', venue_area: '',
  price: 0, capacity: 0, custom_questions: [], price_includes: '', llm_notes: '',
  is_published: false, guild_path_exclusive: false, replay_pass_free: false, is_collaboration: false,
  externally_managed: false, external_registration_url: '', google_photos_url: '',
};

export default function EventDrawer({ mode }: Props) {
  const navigate = useNavigate();
  const { id } = useParams();
  const [searchParams] = useSearchParams();
  const copyFromId = searchParams.get('copy');
  const [form, setForm] = useState<Partial<Event>>(empty);
  const [initial, setInitial] = useState<Partial<Event>>(empty);
  const [loading, setLoading] = useState(mode === 'edit');
  const [saving, setSaving] = useState(false);
  const [showErrors, setShowErrors] = useState(false);
  const [serverError, setServerError] = useState<string | null>(null);
  const [venueSuggestions, setVenueSuggestions] = useState<string[]>([]);
  const [guestAdmins, setGuestAdmins] = useState<string[]>([]);
  const [guestInput, setGuestInput] = useState('');
  const [initialGuests, setInitialGuests] = useState<string[]>([]);
  const [deletable, setDeletable] = useState<EventDeletability | null>(null);
  const [tournaments, setTournaments] = useState<TournamentListItem[]>([]);
  const [tournamentsLoaded, setTournamentsLoaded] = useState(false);
  const [askDelete, setAskDelete] = useState(false);
  const [deleting, setDeleting] = useState(false);

  useEffect(() => {
    let cancelled = false;
    if (mode === 'edit' && id) {
      setLoading(true);
      setTournaments([]);
      setTournamentsLoaded(false);

      const eventReq = fetchAdmin<{ event: Event; deletable?: EventDeletability }>(`/api/admin/events/${id}`)
        .then((r) => {
          if (cancelled) return;
          setForm(r.event);
          setInitial(r.event);
          setDeletable(r.deletable ?? null);
          const loaded = ((r.event as Event & { guest_admins?: string[] }).guest_admins) ?? [];
          setGuestAdmins(loaded);
          setInitialGuests(loaded);
        })
        .catch(showApiError);

      const tournamentsReq = fetchAdmin<{ tournaments: TournamentListItem[] }>(
        `/api/admin/tournaments?event_id=${encodeURIComponent(id)}`,
      )
        .then((r) => {
          if (cancelled) return;
          setTournaments(r.tournaments ?? []);
          setTournamentsLoaded(true);
        })
        .catch(() => {
          // Leave tournamentsLoaded false so event editing still works without
          // falsely offering "Create tournament" when the lookup fails.
        });

      Promise.all([eventReq, tournamentsReq]).finally(() => {
        if (!cancelled) setLoading(false);
      });
    } else {
      // Smart default for create: clone the most recent published event.
      fetchAdmin<{ events: Event[] }>('/api/admin/events')
        .then((r) => {
          if (cancelled) return;
          const sorted = [...r.events].sort((a, b) => Date.parse(b.created_at) - Date.parse(a.created_at));
          const latest = (copyFromId ? r.events.find((e) => e.id === copyFromId) : null)
            || sorted.find((e) => e.is_published)
            || sorted[0];
          if (latest) {
            const nextDate = new Date();
            nextDate.setDate(nextDate.getDate() + 14);
            const cloned: Partial<Event> = {
              ...empty,
              name: copyFromId ? latest.name : '',
              description: copyFromId ? (latest.description || '') : '',
              date: nextDate.toISOString(),
              venue_name: latest.venue_name || '',
              venue_area: latest.venue_area || '',
              price: latest.price,
              capacity: latest.capacity,
              custom_questions: latest.custom_questions || [],
              price_includes: latest.price_includes || '',
            };
            setForm(cloned);
            setInitial(cloned);
          }
          // Build venue suggestion list from distinct venues.
          const seen = new Set<string>();
          const suggestions: string[] = [];
          for (const e of r.events) {
            if (e.venue_name && !seen.has(e.venue_name)) {
              seen.add(e.venue_name);
              suggestions.push(e.venue_name);
            }
          }
          setVenueSuggestions(suggestions);
        })
        .catch(() => {});
    }
    return () => { cancelled = true; };
  }, [mode, id]);

  const errors: ValidationErrors = useMemo(() => validateEvent(form), [form]);
  const errorCount = Object.keys(errors).length;
  const dirty = useMemo(
    () => JSON.stringify(form) !== JSON.stringify(initial) || JSON.stringify(guestAdmins) !== JSON.stringify(initialGuests),
    [form, initial, guestAdmins, initialGuests],
  );

  function close() {
    if (mode === 'edit' && id) navigate(`/events/${id}`);
    else navigate('/events');
  }

  async function save() {
    setShowErrors(true);
    if (errorCount > 0) {
      const first = Object.keys(errors)[0];
      const el = document.getElementById(`field-${first}`);
      el?.scrollIntoView({ block: 'center', behavior: 'smooth' });
      el?.focus();
      return;
    }
    setSaving(true);
    setServerError(null);
    try {
      const external = form.externally_managed === true;
      const payload = {
        ...form,
        date: form.date ? new Date(form.date).toISOString() : '',
        end_date: form.end_date ? new Date(form.end_date).toISOString() : null,
        is_all_day: !!form.is_all_day,
        google_photos_url: form.google_photos_url?.trim() || null,
        ...(external
          ? {
              capacity: 0,
              price: 0,
              custom_questions: [],
              price_includes: null,
              guild_path_exclusive: false,
              replay_pass_free: false,
              is_collaboration: false,
              external_registration_url: form.external_registration_url?.trim() || null,
            }
          : {
              custom_questions: form.custom_questions || [],
              external_registration_url: null,
            }),
        ...(mode === 'edit'
          ? { guest_admins: !external && form.is_collaboration ? guestAdmins : [] }
          : {}),
      };
      if (mode === 'create') {
        await fetchAdmin('/api/admin/events', { method: 'POST', body: JSON.stringify(payload) });
        toast.success('Event created');
      } else {
        await fetchAdmin(`/api/admin/events/${id}`, { method: 'PATCH', body: JSON.stringify(payload) });
        toast.success('Event updated');
      }
      navigate('/events');
    } catch (err) {
      setServerError(err instanceof Error ? err.message : 'Something went wrong.');
    } finally {
      setSaving(false);
    }
  }

  async function remove() {
    setDeleting(true);
    setServerError(null);
    try {
      await fetchAdmin(`/api/admin/events/${id}`, { method: 'DELETE' });
      toast.success('Event deleted');
      navigate('/events');
    } catch (err) {
      // Usually means the event stopped being deletable while the form was open
      // (someone registered, it got published), so the banner explains it.
      setAskDelete(false);
      setServerError(err instanceof Error ? err.message : 'Could not delete this event.');
    } finally {
      setDeleting(false);
    }
  }

  function set<K extends keyof Event>(k: K, v: Event[K]) { setForm((f) => ({ ...f, [k]: v })); }

  // Deleting is only offered for an unsaved-to-the-world draft that hasn't
  // happened yet; the server decides, since the form's copy can be stale.
  // Published / past events simply don't show the option — the two reasons an
  // admin wouldn't expect (registrations, money) are spelled out instead.
  const justUnpublished = deletable?.blocked_by === 'published' && !form.is_published;
  const deleteSection = mode === 'edit' && deletable && (deletable.allowed || justUnpublished || deletable.blocked_by === 'registrations' || deletable.blocked_by === 'finance' || deletable.blocked_by === 'tournaments') ? (
    <div className="rounded-md border border-destructive/40 p-3 space-y-2">
      <Label className="block">Delete this event</Label>
      {deletable.allowed ? (
        <>
          <p className="text-xs text-muted-foreground">
            It's a draft that hasn't happened yet, so it was never on the website and nobody registered.
          </p>
          <Button variant="destructive" size="sm" onClick={() => setAskDelete(true)} disabled={saving}>
            Delete event
          </Button>
          <Dialog open={askDelete} onOpenChange={(o) => { if (!o && !deleting) setAskDelete(false); }}>
            <DialogContent>
              <DialogHeader>
                <DialogTitle>Delete “{form.name || 'this event'}”?</DialogTitle>
              </DialogHeader>
              <div className="text-sm text-muted-foreground space-y-2">
                <p>The event and everything set up on it goes for good. This can't be undone.</p>
                {!!deletable?.leads && (
                  <p>
                    {deletable.leads === 1
                      ? '1 person started registering and left their phone number — that will be deleted too.'
                      : `${deletable.leads} people started registering and left their phone numbers — those will be deleted too.`}
                  </p>
                )}
                {!!deletable?.guest_admins && (
                  <p>
                    {deletable.guest_admins === 1
                      ? '1 guest admin will lose access to this event.'
                      : `${deletable.guest_admins} guest admins will lose access to this event.`}
                  </p>
                )}
                <p>No one has registered for it, so nobody will be affected.</p>
              </div>
              <DialogFooter>
                <Button variant="ghost" onClick={() => setAskDelete(false)} disabled={deleting}>Keep it</Button>
                <Button variant="destructive" onClick={remove} disabled={deleting}>
                  {deleting ? 'Deleting…' : 'Delete event'}
                </Button>
              </DialogFooter>
            </DialogContent>
          </Dialog>
        </>
      ) : (
        <p className="text-xs text-muted-foreground">
          {justUnpublished ? 'Save this change first, then you can delete the event.' : deletable.reason}
        </p>
      )}
    </div>
  ) : null;

  function field(key: string, label: string, control: React.ReactNode) {
    const err = showErrors ? errors[key] : undefined;
    return (
      <div id={`field-${key}`}>
        <Label className={err ? 'text-destructive' : undefined}>{label}</Label>
        {control}
        {err && <div className="text-xs text-destructive mt-1">{err}</div>}
      </div>
    );
  }

  return (
    <FormDrawer
      open
      size="lg"
      title={mode === 'create' ? 'New event' : 'Edit event'}
      subtitle={mode === 'create' ? 'Drafts stay hidden from the website until you publish' : undefined}
      dirty={dirty}
      saving={saving}
      onCancel={close}
      onSave={save}
      errorCount={showErrors ? errorCount : 0}
      errorMessage={serverError}
    >
      {loading ? <p>Loading…</p> : (
        <>
          {field('name', 'Name', (
            <Input value={form.name || ''} onChange={(e) => set('name', e.target.value)} />
          ))}
          {field('description', 'Description', (
            <Textarea value={form.description || ''} onChange={(e) => set('description', e.target.value)} rows={4} />
          ))}
          <div className="rounded-md border p-3 space-y-3">
            <div className="flex items-center gap-2">
              <Switch
                checked={!!form.is_all_day}
                onCheckedChange={(c) => setForm((f) => ({
                  ...f,
                  is_all_day: c,
                  date: c && f.date ? istMidnight(f.date) : f.date,
                  end_date: c && f.end_date ? istMidnight(f.end_date) : f.end_date,
                }))}
              />
              <Label>All day (no start time)</Label>
            </div>
            {field('date', form.end_date ? 'Starts' : 'When', (
              <DateTimePicker
                value={form.date || ''}
                onChange={(iso) => set('date', iso)}
                dateOnly={!!form.is_all_day}
              />
            ))}
            <div className="flex items-start gap-2">
              <Switch
                checked={!!form.end_date}
                onCheckedChange={(c) => set('end_date', c ? defaultEnd(form.date, !!form.is_all_day) : null)}
              />
              <div className="flex-1">
                <Label>Set an end</Label>
                <p className="text-xs text-muted-foreground mt-0.5">
                  Turn this on for an event that runs across several days, or to show when a
                  single session wraps up. The event stays listed as upcoming until it ends.
                </p>
              </div>
            </div>
            {form.end_date && field('end_date', 'Ends', (
              <DateTimePicker
                value={form.end_date || ''}
                onChange={(iso) => set('end_date', iso)}
                dateOnly={!!form.is_all_day}
              />
            ))}
          </div>
          <div className="flex items-start gap-2">
            <Switch
              checked={!!form.externally_managed}
              onCheckedChange={(c) => set('externally_managed', c)}
            />
            <div className="flex-1">
              <Label>Registrations managed externally</Label>
              <p className="text-xs text-muted-foreground mt-0.5">
                A partner handles registration. BGC will list the event and send visitors to their website.
              </p>
            </div>
          </div>
          {form.externally_managed ? (
            <div className="rounded-md border p-3 space-y-2">
              {field('external_registration_url', 'Partner registration URL', (
                <Input
                  type="url"
                  inputMode="url"
                  placeholder="https://partner.example/register"
                  value={form.external_registration_url || ''}
                  onChange={(e) => set('external_registration_url', e.target.value)}
                />
              ))}
              <p className="text-xs text-muted-foreground">
                Capacity, price, Guild Path access, and custom questions are not used for this event.
              </p>
            </div>
          ) : (
            <div className="grid grid-cols-2 gap-3">
              {field('capacity', 'Capacity', (
                <NumberInput value={form.capacity ?? null} onChange={(n) => set('capacity', n ?? 0)} aria-label="Capacity" />
              ))}
              {field('price', 'Price (₹)', (
                <NumberInput value={form.price ?? null} onChange={(n) => set('price', n ?? 0)} allowRupees aria-label="Price" />
              ))}
            </div>
          )}
          {field('venue_name', 'Venue name', (
            <>
              <Input list="venue-suggestions" value={form.venue_name || ''} onChange={(e) => set('venue_name', e.target.value)} />
              <datalist id="venue-suggestions">
                {venueSuggestions.map((v) => <option key={v} value={v} />)}
              </datalist>
            </>
          ))}
          {field('venue_area', 'Venue area', (
            <Input value={form.venue_area || ''} onChange={(e) => set('venue_area', e.target.value)} />
          ))}
          {!form.externally_managed && field('price_includes', 'Price includes', (
            <Input value={form.price_includes || ''} onChange={(e) => set('price_includes', e.target.value)} />
          ))}
          {field('llm_notes', 'Notes for DM agent', (
            <Textarea
              rows={4}
              placeholder="Anything the Instagram DM agent should know that isn't in the other fields (e.g. BYOB, side-entrance for wheelchairs, kid-friendly until 8pm)."
              value={form.llm_notes || ''}
              onChange={(e) => set('llm_notes', e.target.value)}
            />
          ))}
          <div className="flex items-center gap-2">
            <Switch checked={!!form.is_published} onCheckedChange={(c) => set('is_published', c)} />
            <Label>Published</Label>
          </div>
          {!form.externally_managed && (
            <div className="flex items-start gap-2">
              <Switch
                checked={!!form.guild_path_exclusive}
                onCheckedChange={(c) => set('guild_path_exclusive', c)}
              />
              <div>
                <Label>Guild Path Exclusive</Label>
                <p className="text-xs text-muted-foreground mt-0.5">
                  Only current Guild Path members can register on the public site.
                </p>
              </div>
            </div>
          )}
          {!form.externally_managed && (
            <div className="flex items-start gap-2">
              <Switch
                checked={!!form.replay_pass_free}
                onCheckedChange={(c) => set('replay_pass_free', c)}
              />
              <div>
                <Label>Free for REPLAY pass holders</Label>
                <p className="text-xs text-muted-foreground mt-0.5">
                  Anyone with a confirmed pass for the latest REPLAY gets their own seat free —
                  including people they book seats for, if those numbers hold a pass too.
                  One pass covers one seat. Seats without a pass cost full price.
                </p>
              </div>
            </div>
          )}
          {!form.externally_managed && (
            <div className="flex items-start gap-2">
              <Switch
                checked={!!form.is_collaboration}
                onCheckedChange={(c) => set('is_collaboration', c)}
              />
              <div className="flex-1">
                <Label>Collaboration event</Label>
                <p className="text-xs text-muted-foreground mt-0.5">
                  Lets guest admins from a partner community manage this event's registrations only.
                  Access auto-expires 2 days after the event date.
                </p>
              </div>
            </div>
          )}
          {!form.externally_managed && form.is_collaboration && mode === 'edit' && (
            <div className="rounded-md border p-3 space-y-2">
              <Label className="block">Guest admin emails</Label>
              <div className="flex flex-wrap gap-1">
                {guestAdmins.map((email) => (
                  <span key={email} className="inline-flex items-center gap-1 text-xs bg-muted rounded px-2 py-1">
                    {email}
                    <button
                      type="button"
                      className="text-muted-foreground hover:text-destructive"
                      onClick={() => setGuestAdmins((list) => list.filter((e) => e !== email))}
                      aria-label={`Remove ${email}`}
                    >
                      ×
                    </button>
                  </span>
                ))}
                {guestAdmins.length === 0 && <span className="text-xs text-muted-foreground">No guests yet.</span>}
              </div>
              <div className="flex gap-2">
                <Input
                  value={guestInput}
                  placeholder="partner@community.in"
                  onChange={(e) => setGuestInput(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter') {
                      e.preventDefault();
                      const email = guestInput.trim().toLowerCase();
                      if (email.includes('@') && !guestAdmins.includes(email)) {
                        setGuestAdmins((list) => [...list, email]);
                      }
                      setGuestInput('');
                    }
                  }}
                />
              </div>
              <p className="text-xs text-muted-foreground">Press Enter to add. They log in at this admin URL with the email you list.</p>
            </div>
          )}
          {!form.externally_managed && (
            <div>
              <Label className="block mb-2">Custom questions</Label>
              <CustomQuestionsEditor
                value={form.custom_questions || []}
                onChange={(qs: CustomQuestion[]) => set('custom_questions', qs)}
              />
            </div>
          )}
          <div className="space-y-1">
            {field('google_photos_url', 'Google Photos album (optional)', (
              <Input
                type="url"
                inputMode="url"
                placeholder="https://photos.app.goo.gl/…"
                value={form.google_photos_url || ''}
                onChange={(e) => set('google_photos_url', e.target.value)}
              />
            ))}
            <p className="text-xs text-muted-foreground">
              In Google Photos, open the album, tap Share → Create link, and paste it here. Once the
              event is published, the album shows on the website's Photos page alongside the Drive folders.
            </p>
          </div>
          {mode === 'edit' && id && tournamentsLoaded && (
            tournaments.length === 0 ? (
              <div className="rounded-md border bg-muted/30 p-3 flex items-center justify-between gap-3">
                <div className="min-w-0">
                  <div className="text-sm font-medium flex items-center gap-1.5">
                    <Trophy className="h-4 w-4 text-primary shrink-0" />
                    Tournament
                  </div>
                  <p className="text-xs text-muted-foreground mt-0.5">
                    Run a tournament using this event’s confirmed attendees.
                  </p>
                </div>
                <Button asChild variant="outline" size="sm" className="shrink-0">
                  <Link to={`/tournaments/new?event=${id}`}>Create tournament</Link>
                </Button>
              </div>
            ) : tournaments.length === 1 ? (
              <div className="rounded-md border bg-muted/30 p-3 flex items-center justify-between gap-3">
                <div className="min-w-0">
                  <div className="text-sm font-medium flex items-center gap-1.5 min-w-0">
                    <Trophy className="h-4 w-4 text-primary shrink-0" />
                    <span className="truncate">{tournaments[0].name}</span>
                  </div>
                  <div className="flex items-center gap-2 mt-1 flex-wrap">
                    <TournamentStatusBadge status={tournaments[0].status} />
                    <span className="text-xs text-muted-foreground">
                      {TOURNAMENT_FORMAT_META[tournaments[0].format]?.label ?? tournaments[0].format}
                    </span>
                  </div>
                </div>
                <Button asChild variant="outline" size="sm" className="shrink-0">
                  <Link to={`/tournaments/${tournaments[0].id}`}>Open tournament</Link>
                </Button>
              </div>
            ) : (
              <div className="rounded-md border bg-muted/30 p-3 space-y-2.5">
                <div className="text-sm font-medium flex items-center gap-1.5">
                  <Trophy className="h-4 w-4 text-primary shrink-0" />
                  Tournaments ({tournaments.length})
                </div>
                <div className="divide-y">
                  {tournaments.map((t) => (
                    <div
                      key={t.id}
                      className="py-2 first:pt-0 last:pb-0 flex items-center justify-between gap-3"
                    >
                      <div className="min-w-0">
                        <div className="text-sm font-medium truncate">{t.name}</div>
                        <div className="flex items-center gap-2 mt-1 flex-wrap">
                          <TournamentStatusBadge status={t.status} />
                          <span className="text-xs text-muted-foreground">
                            {TOURNAMENT_FORMAT_META[t.format]?.label ?? t.format}
                          </span>
                        </div>
                      </div>
                      <Button asChild variant="outline" size="sm" className="shrink-0">
                        <Link to={`/tournaments/${t.id}`}>Open</Link>
                      </Button>
                    </div>
                  ))}
                </div>
              </div>
            )
          )}
          {deleteSection}
        </>
      )}
    </FormDrawer>
  );
}
