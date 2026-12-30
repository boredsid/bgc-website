import { useEffect, useMemo, useState } from 'react';
import { Link, useNavigate, useParams, useSearchParams } from 'react-router-dom';
import { Plus, Trash2, Trophy } from 'lucide-react';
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
import {
  INVITE_FIELDS, leaksJoinLink, ONLINE_MAX_SEATS, ONLINE_PLATFORMS, peopleCount, type EventInvite,
} from '@/lib/onlineEvent';
import { validateEvent, type ValidationErrors } from '@/lib/validation';
import { addIstDays, addIstHours, istMidnight } from '@/lib/ist';
import { TOURNAMENT_FORMAT_META } from '@/lib/tournaments';
import { toast } from 'sonner';
import type { Event, CustomQuestion, EventDeletability, TournamentListItem } from '@/lib/types';

interface Props { mode: 'create' | 'edit' }

type SectionId = 'basics' | 'tickets' | 'questions' | 'rules' | 'website';

/** Sensible first guess when an admin turns the end on: next day, or +3 hours. */
function defaultEnd(startIso: string | null | undefined, allDay: boolean): string {
  const from = startIso && !Number.isNaN(Date.parse(startIso)) ? startIso : new Date().toISOString();
  return allDay ? istMidnight(addIstDays(from, 1)) : addIstHours(from, 3);
}

const empty: Partial<Event> = {
  name: '', description: '', date: '', end_date: null, is_all_day: false,
  venue_name: '', venue_area: '', is_online: false, join_url: '', join_instructions: '', whatsapp_group_url: '',
  price: 0, capacity: 0, custom_questions: [], price_includes: '', llm_notes: '',
  is_published: false, guild_path_exclusive: false, replay_pass_free: false, is_collaboration: false,
  externally_managed: false, external_registration_url: '', google_photos_url: '',
};

/** The exact text the Instagram bot is given about this event. */
function BotEventPreview({ eventId, unsaved }: { eventId: string; unsaved: boolean }) {
  const [text, setText] = useState<string | null | undefined>(undefined);
  const [loading, setLoading] = useState(false);
  async function show() {
    setLoading(true);
    try {
      setText((await fetchAdmin<{ text: string | null }>(`/api/admin/instagram/event-preview/${eventId}`)).text);
    } catch (err) {
      showApiError(err);
    } finally {
      setLoading(false);
    }
  }
  return (
    <div className="space-y-2 -mt-2">
      <Button type="button" size="sm" variant="outline" disabled={loading} onClick={text === undefined ? show : () => setText(undefined)}>
        {loading ? 'Loading…' : text === undefined ? 'See what the bot knows' : 'Hide'}
      </Button>
      {text !== undefined && (
        <div className="fr-card p-3 text-[14px] text-[#3B362F] whitespace-pre-wrap [overflow-wrap:anywhere]">
          {text ?? 'Nothing yet. The bot only knows about published events that aren’t over.'}
          {text && unsaved && <p className="mt-2 text-[#78350F] font-medium">Your unsaved changes aren’t included.</p>}
        </div>
      )}
    </div>
  );
}

function SwitchRow({
  title,
  description,
  checked,
  onCheckedChange,
  ariaLabel,
}: {
  title: string;
  description?: string;
  checked: boolean;
  onCheckedChange: (next: boolean) => void;
  ariaLabel?: string;
}) {
  return (
    <div className="flex items-center justify-between gap-3 py-3 first:pt-2.5 last:pb-2.5">
      <div className="min-w-0 flex-1">
        <div className="text-[15px] font-semibold text-[#1A1A1A] leading-snug">{title}</div>
        {description && (
          <p className="text-[13px] text-[#5E574C] mt-0.5 leading-snug">{description}</p>
        )}
      </div>
      <Switch
        checked={checked}
        onCheckedChange={onCheckedChange}
        aria-label={ariaLabel || title}
      />
    </div>
  );
}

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
  const [askInvites, setAskInvites] = useState<{ invite: EventInvite; publishOverride?: boolean } | null>(null);
  const [activeSection, setActiveSection] = useState<SectionId>('basics');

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
          const lastInPerson = sorted.find((e) => e.is_published && !e.is_online);
          if (latest) {
            const nextDate = new Date();
            nextDate.setDate(nextDate.getDate() + 14);
            const cloned: Partial<Event> = {
              ...empty,
              name: copyFromId ? latest.name : '',
              description: copyFromId ? (latest.description || '') : '',
              date: nextDate.toISOString(),
              // A copy of an online event stays online but needs its own link. A
              // plain new event always starts in person.
              is_online: copyFromId ? !!latest.is_online : false,
              venue_name: (copyFromId || !latest.is_online ? latest : lastInPerson)?.venue_name || '',
              venue_area: (copyFromId || !latest.is_online ? latest : lastInPerson)?.venue_area || '',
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
            if (e.venue_name && !e.is_online && !seen.has(e.venue_name)) {
              seen.add(e.venue_name);
              suggestions.push(e.venue_name);
            }
          }
          setVenueSuggestions(suggestions);
        })
        .catch(() => {});
    }
    return () => { cancelled = true; };
  }, [mode, id, copyFromId]);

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

  function addGuestEmail() {
    const email = guestInput.trim().toLowerCase();
    if (!email) return;
    if (!email.includes('@')) {
      toast.error('Enter a valid email address');
      return;
    }
    if (!guestAdmins.includes(email)) {
      setGuestAdmins((list) => [...list, email]);
    }
    setGuestInput('');
  }

  /** Turning online on or off swaps the place, and puts back what was there if undone. */
  function setOnline(next: boolean) {
    setForm((f) => {
      const undo = !!initial.is_online === next;
      return {
        ...f,
        is_online: next,
        venue_name: undo ? initial.venue_name ?? '' : '',
        venue_area: undo ? initial.venue_area ?? '' : '',
        // Usually a cover charge or food, neither of which applies online.
        price_includes: undo ? initial.price_includes ?? '' : next ? '' : f.price_includes,
      };
    });
  }

  const offerQuiet = !!askInvites?.invite.people && askInvites.invite.can_save_quietly;
  function answerInvites(answer: 'email' | 'quiet') {
    const publishOverride = askInvites?.publishOverride;
    setAskInvites(null);
    save(publishOverride, answer);
  }

  async function save(publishOverride?: boolean, invites: 'ask' | 'email' | 'quiet' = 'ask') {
    const nextPublished = publishOverride ?? !!form.is_published;
    const candidateForm = publishOverride === undefined ? form : { ...form, is_published: nextPublished };
    const candidateErrors = validateEvent(candidateForm);
    setShowErrors(true);
    if (Object.keys(candidateErrors).length > 0) {
      const first = Object.keys(candidateErrors)[0];
      const el = document.getElementById(`field-${first}`);
      el?.scrollIntoView({ block: 'center', behavior: 'smooth' });
      el?.focus();
      return;
    }
    setSaving(true);
    setServerError(null);
    try {
      const external = candidateForm.externally_managed === true;
      const online = !!candidateForm.is_online;
      // Google emails everyone who is booked, so say who before it happens.
      const invitesChange = mode === 'edit' && online && !external && Date.parse(initial.ends_at ?? '') > Date.now()
        && (!initial.is_online || INVITE_FIELDS.some((k) => (candidateForm[k] || null) !== (initial[k] || null)));
      if (invitesChange && invites === 'ask') {
        const invite = await fetchAdmin<EventInvite>(`/api/admin/events/${id}/invite`);
        if (invite.people > 0 || invite.missing_email.length > 0) {
          setAskInvites({ invite, publishOverride });
          return;
        }
      }
      const payload = {
        ...candidateForm,
        is_published: nextPublished,
        date: candidateForm.date ? new Date(candidateForm.date).toISOString() : '',
        end_date: candidateForm.end_date ? new Date(candidateForm.end_date).toISOString() : null,
        is_all_day: !!candidateForm.is_all_day,
        google_photos_url: candidateForm.google_photos_url?.trim() || null,
        is_online: online,
        venue_area: online ? null : candidateForm.venue_area,
        join_url: online && !external ? candidateForm.join_url?.trim() || null : null,
        join_instructions: online && !external ? candidateForm.join_instructions?.trim() || null : null,
        ...(external
          ? {
              capacity: 0,
              price: 0,
              custom_questions: [],
              price_includes: null,
              guild_path_exclusive: false,
              replay_pass_free: false,
              is_collaboration: false,
              external_registration_url: candidateForm.external_registration_url?.trim() || null,
            }
          : {
              custom_questions: candidateForm.custom_questions || [],
              external_registration_url: null,
            }),
        ...(mode === 'edit'
          ? { guest_admins: !external && candidateForm.is_collaboration ? guestAdmins : [] }
          : {}),
        ...(invites === 'quiet' ? { notify_guests: false } : {}),
      };
      if (mode === 'create') {
        const res = await fetchAdmin<{ event?: Event; warning?: string }>('/api/admin/events', {
          method: 'POST',
          body: JSON.stringify(payload),
        });
        toast.success(nextPublished ? 'Event published' : 'Event draft saved');
        if (res.warning) toast.warning(res.warning);
        if (res.event?.id) navigate(`/events/${res.event.id}`);
        else navigate('/events');
      } else {
        const res = await fetchAdmin<{ warning?: string } | undefined>(`/api/admin/events/${id}`, { method: 'PATCH', body: JSON.stringify(payload) });
        if (res?.warning) toast.warning(res.warning);
        toast.success(invites === 'quiet' ? 'Event updated without emailing anyone' : publishOverride === true ? 'Event published' : 'Event updated');
        navigate(id ? `/events/${id}` : '/events');
      }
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

  function jumpTo(section: SectionId) {
    setActiveSection(section);
    const el = document.getElementById(`event-sec-${section}`);
    el?.scrollIntoView({ behavior: 'smooth', block: 'start' });
  }

  function field(key: string, label: string, control: React.ReactNode, hint?: string) {
    const err = showErrors ? errors[key] : undefined;
    return (
      <div id={`field-${key}`} className="min-w-0 space-y-1.5">
        <Label className={err ? 'text-[#991B1B]' : undefined}>{label}</Label>
        {control}
        {hint && !err && <p className="text-[13px] text-[#5E574C] leading-snug">{hint}</p>}
        {err && <div className="text-[13px] text-[#991B1B]">{err}</div>}
      </div>
    );
  }

  const linkWarning = (text: string | null | undefined, who: string) => (
    form.is_online && leaksJoinLink(text, form.join_url)
      ? <p role="alert" className="text-[13px] text-[#78350F] font-medium -mt-2">This looks like a joining link. {who} can see this box, so put the link under Joining link instead.</p>
      : null
  );

  const questionCount = (form.custom_questions || []).length;
  const botKnowsLittle = !form.externally_managed && questionCount === 0
    && !form.description?.trim() && !form.llm_notes?.trim();
  const sections: Array<{ id: SectionId; label: string }> = [
    { id: 'basics', label: 'Basics' },
    { id: 'tickets', label: 'Tickets' },
    ...(!form.externally_managed
      ? [{ id: 'questions' as const, label: questionCount > 0 ? `Questions · ${questionCount}` : 'Questions' }]
      : []),
    ...(!form.externally_managed ? [{ id: 'rules' as const, label: 'Who can book' }] : []),
    { id: 'website', label: 'Website' },
  ];

  // Deleting is only offered for an unsaved-to-the-world draft that hasn't
  // happened yet; the server decides, since the form's copy can be stale.
  const justUnpublished = deletable?.blocked_by === 'published' && !form.is_published;
  const showDeleteSection =
    mode === 'edit' &&
    deletable &&
    (deletable.allowed ||
      justUnpublished ||
      deletable.blocked_by === 'registrations' ||
      deletable.blocked_by === 'finance' ||
      deletable.blocked_by === 'tournaments');

  const isDraft = !form.is_published;
  const subtitle = mode === 'create'
    ? 'Drafts stay hidden from the website until you publish'
    : loading
      ? 'Loading event…'
      : `${form.name || 'Untitled'} · ${form.is_published ? 'live on the website' : 'draft, not on the website'}`;

  return (
    <>
      <FormDrawer
        open
        size="lg"
        title={mode === 'create' ? 'New event' : 'Edit event'}
        subtitle={subtitle}
        dirty={dirty}
        saving={saving}
        onCancel={close}
        onSave={() => save(isDraft ? true : undefined)}
        saveLabel={isDraft ? 'Publish' : 'Save changes'}
        secondaryAction={
          isDraft
            ? { label: 'Save draft', onClick: () => save(false) }
            : undefined
        }
        extraFooter={
          mode === 'edit' && deletable?.allowed ? (
            <Button
              type="button"
              variant="destructive"
              size="sm"
              className="hidden sm:inline-flex"
              onClick={() => setAskDelete(true)}
              disabled={saving}
            >
              Delete draft
            </Button>
          ) : undefined
        }
        errorCount={showErrors ? errorCount : 0}
        errorMessage={serverError}
        headerExtra={
          !loading ? (
            <nav
              aria-label="Editor sections"
              className="flex items-center gap-4 lg:gap-5 overflow-x-auto no-scrollbar -mb-px"
            >
              {sections.map((sec) => {
                const active = activeSection === sec.id;
                return (
                  <button
                    key={sec.id}
                    type="button"
                    onClick={() => jumpTo(sec.id)}
                    className={`shrink-0 py-2.5 text-[14px] font-semibold border-b-[3px] transition-colors cursor-pointer whitespace-nowrap ${
                      active
                        ? 'border-[#1A1A1A] text-[#1A1A1A]'
                        : 'border-transparent text-[#5E574C] hover:text-[#1A1A1A]'
                    }`}
                  >
                    {sec.label}
                  </button>
                );
              })}
            </nav>
          ) : undefined
        }
      >
        {loading ? (
          <div className="space-y-3">
            <div className="h-11 rounded-xl bg-[#EDE3D3] animate-pulse" />
            <div className="h-24 rounded-xl bg-[#EDE3D3] animate-pulse" />
            <div className="h-32 fr-card animate-pulse" />
          </div>
        ) : (
          <div className="space-y-7 pb-2">
            {/* BASICS */}
            <section id="event-sec-basics" className="space-y-4 scroll-mt-4">
              <h2 className="fr-lbl">Basics</h2>

              {field('name', 'Name', (
                <Input
                  value={form.name || ''}
                  onChange={(e) => set('name', e.target.value)}
                  placeholder="e.g. Tabletop Tour, Mind Games"
                  className="h-11"
                />
              ))}

              {field(
                'description',
                'Short description',
                (
                  <Textarea
                    value={form.description || ''}
                    onChange={(e) => set('description', e.target.value)}
                    rows={3}
                    placeholder="What games you’re playing and what to expect"
                  />
                ),
                'Shown on the website. To link words, type [house rules](https://example.com)',
              )}
              {linkWarning(form.description, 'Anyone on the website')}

              {field('date', form.end_date ? 'Starts' : 'When', (
                <DateTimePicker
                  value={form.date || ''}
                  onChange={(iso) => set('date', iso)}
                  dateOnly={!!form.is_all_day}
                />
              ))}

              <div className="fr-card px-4 divide-y divide-[#F0E8DC]">
                <SwitchRow
                  title="All day"
                  description="No start time, like a convention day"
                  checked={!!form.is_all_day}
                  onCheckedChange={(c) => setForm((f) => ({
                    ...f,
                    is_all_day: c,
                    date: c && f.date ? istMidnight(f.date) : f.date,
                    end_date: c && f.end_date ? istMidnight(f.end_date) : f.end_date,
                  }))}
                />
                <SwitchRow
                  title="Runs over several days"
                  description="Adds an end date or finish time. Stays listed as upcoming until it ends."
                  checked={!!form.end_date}
                  onCheckedChange={(c) => set('end_date', c ? defaultEnd(form.date, !!form.is_all_day) : null)}
                />
              </div>

              {form.end_date && field('end_date', 'Ends', (
                <DateTimePicker
                  value={form.end_date || ''}
                  onChange={(iso) => set('end_date', iso)}
                  dateOnly={!!form.is_all_day}
                />
              ))}

              <div className="fr-card px-4">
                <SwitchRow
                  title="Online event"
                  description={form.is_online && !form.externally_managed
                    ? 'Everyone confirmed gets a Google Calendar invite with the joining link.'
                    : 'People join from home, over Discord or a video call'}
                  checked={!!form.is_online}
                  onCheckedChange={setOnline}
                />
              </div>

              {form.is_online && (
                <>
                  {field('venue_name', 'Where online', (
                    <>
                      <Input
                        value={form.venue_name || ''}
                        onChange={(e) => set('venue_name', e.target.value)}
                        placeholder="e.g. Discord"
                        aria-label="Where online"
                        className="h-11"
                      />
                      <div className="flex flex-wrap gap-2 pt-1">
                        {ONLINE_PLATFORMS.map((p) => (
                          <button
                            key={p}
                            type="button"
                            aria-pressed={form.venue_name === p}
                            onClick={() => set('venue_name', p)}
                            className={`min-h-[40px] rounded-full border px-3.5 text-[14px] font-semibold cursor-pointer ${
                              form.venue_name === p ? 'border-[#1A1A1A] bg-[#1A1A1A] text-white' : 'border-[#CDBFA9] bg-white text-[#1A1A1A]'
                            }`}
                          >
                            {p}
                          </button>
                        ))}
                      </div>
                    </>
                  ), 'Shown on the website, so people know what they need')}
                  {!form.externally_managed && (
                    <>
                      {field('join_url', 'Joining link', (
                        <Input
                          type="url"
                          inputMode="url"
                          value={form.join_url || ''}
                          onChange={(e) => set('join_url', e.target.value)}
                          placeholder="https://discord.gg/…"
                          aria-label="Joining link"
                          className="h-11"
                        />
                      ), 'Never shown on the website. You can add it later, and everyone booked gets an updated invite.')}
                      {field('join_instructions', 'How to join (optional)', (
                        <Textarea
                          rows={3}
                          value={form.join_instructions || ''}
                          onChange={(e) => set('join_instructions', e.target.value)}
                          placeholder="e.g. Join the voice channel called Townsquare. You’ll need a mic."
                          aria-label="How to join"
                        />
                      ), 'Goes in the invite, under the link')}
                    </>
                  )}
                </>
              )}

              {!form.is_online && <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                {field('venue_name', 'Venue', (
                  <>
                    <Input
                      list="venue-suggestions"
                      value={form.venue_name || ''}
                      onChange={(e) => set('venue_name', e.target.value)}
                      placeholder="e.g. Zolives"
                      className="h-11"
                    />
                    <datalist id="venue-suggestions">
                      {venueSuggestions.map((v) => <option key={v} value={v} />)}
                    </datalist>
                  </>
                ))}
                {field('venue_area', 'Area', (
                  <Input
                    value={form.venue_area || ''}
                    onChange={(e) => set('venue_area', e.target.value)}
                    placeholder="e.g. Indiranagar"
                    className="h-11"
                  />
                ))}
              </div>}
            </section>

            {/* TICKETS */}
            <section id="event-sec-tickets" className="space-y-4 pt-5 border-t border-[#E8DECF] scroll-mt-4">
              <h2 className="fr-lbl">Tickets</h2>

              {!form.externally_managed && (
                <>
                  <div className="grid grid-cols-2 gap-3">
                    {field('capacity', 'Seats', (
                      <NumberInput
                        value={form.capacity ?? null}
                        onChange={(n) => set('capacity', n ?? 0)}
                        aria-label="Capacity"
                        className="h-11"
                      />
                    ), form.is_online ? `Up to ${ONLINE_MAX_SEATS} online` : undefined)}
                    {field('price', 'Price per seat (₹)', (
                      <NumberInput
                        value={form.price ?? null}
                        onChange={(n) => set('price', n ?? 0)}
                        allowRupees
                        aria-label="Price"
                        className="h-11"
                      />
                    ))}
                  </div>
                  {field('price_includes', 'Price includes (optional)', (
                    <Input
                      value={form.price_includes || ''}
                      onChange={(e) => set('price_includes', e.target.value)}
                      placeholder="e.g. ₹200 cover charge, game teach-ins"
                      className="h-11"
                    />
                  ))}
                  {field('whatsapp_group_url', 'WhatsApp group link (optional)', (
                    <Input
                      inputMode="url"
                      value={form.whatsapp_group_url || ''}
                      onChange={(e) => set('whatsapp_group_url', e.target.value)}
                      placeholder="https://chat.whatsapp.com/…"
                      aria-label="WhatsApp group link"
                      className="h-11"
                    />
                  ), 'Shown after booking and in the confirmation email. Leave blank to use the BGC group.')}
                </>
              )}

              <div className="fr-card px-4">
                <SwitchRow
                  title="A partner takes the bookings"
                  description="Show their link on the website instead of our booking form."
                  checked={!!form.externally_managed}
                  onCheckedChange={(c) => set('externally_managed', c)}
                />
              </div>

              {form.externally_managed && (
                <div className="fr-card p-4 space-y-2.5">
                  {field('external_registration_url', 'Partner booking URL', (
                    <Input
                      type="url"
                      inputMode="url"
                      placeholder="https://partner.example/register"
                      value={form.external_registration_url || ''}
                      onChange={(e) => set('external_registration_url', e.target.value)}
                      className="h-11"
                    />
                  ))}
                  <p className="text-[13px] text-[#5E574C]">
                    Seats, price, Guild Path access, and custom questions aren’t used for partner-managed events.
                  </p>
                </div>
              )}
            </section>

            {/* QUESTIONS FOR GUESTS */}
            {!form.externally_managed && (
              <section id="event-sec-questions" className="space-y-3 pt-5 border-t border-[#E8DECF] scroll-mt-4">
                <div>
                  <h2 className="fr-lbl">Questions for guests</h2>
                  <p className="text-[13px] text-[#5E574C] mt-1">
                    Extra questions asked during booking. Radio and dropdown options can override seat price or set per-option caps.
                  </p>
                </div>
                <CustomQuestionsEditor
                  value={form.custom_questions || []}
                  onChange={(qs: CustomQuestion[]) => set('custom_questions', qs)}
                />
              </section>
            )}

            {/* WHO CAN BOOK & PARTNERS */}
            {!form.externally_managed && (
              <section id="event-sec-rules" className="space-y-4 pt-5 border-t border-[#E8DECF] scroll-mt-4">
                <h2 className="fr-lbl">Who can book</h2>

                <div className="fr-card px-4 divide-y divide-[#F0E8DC]">
                  <SwitchRow
                    title="Guild members only"
                    description="Others see the event on the website, but only active Guild members can book."
                    checked={!!form.guild_path_exclusive}
                    onCheckedChange={(c) => set('guild_path_exclusive', c)}
                  />
                  <SwitchRow
                    title="Free for REPLAY pass holders"
                    description="One free seat per confirmed pass from the latest REPLAY. Extra seats without a pass pay full price."
                    checked={!!form.replay_pass_free}
                    onCheckedChange={(c) => set('replay_pass_free', c)}
                  />
                  <SwitchRow
                    title="Partner event access"
                    description="Let guest admins from a partner community view and manage this event’s guest list until 2 days after it ends."
                    checked={!!form.is_collaboration}
                    onCheckedChange={(c) => set('is_collaboration', c)}
                  />
                </div>

                {form.is_collaboration && mode === 'edit' && (
                  <div className="fr-card p-4 space-y-3">
                    <div>
                      <Label>Partner emails</Label>
                      <p className="text-[13px] text-[#5E574C] mt-0.5">
                        They sign in at this admin URL with the email listed below.
                      </p>
                    </div>
                    <div className="flex flex-wrap gap-1.5">
                      {guestAdmins.map((email) => (
                        <span
                          key={email}
                          className="inline-flex items-center gap-1.5 text-[13px] font-medium bg-[#F5EFE5] border border-[#E3D8C6] text-[#1A1A1A] rounded-full px-3 py-1"
                        >
                          {email}
                          <button
                            type="button"
                            className="text-[#5E574C] hover:text-[#991B1B] cursor-pointer"
                            onClick={() => setGuestAdmins((list) => list.filter((e) => e !== email))}
                            aria-label={`Remove ${email}`}
                          >
                            ×
                          </button>
                        </span>
                      ))}
                      {guestAdmins.length === 0 && (
                        <span className="text-[13px] text-[#5E574C]">No partner emails added yet.</span>
                      )}
                    </div>
                    <div className="flex gap-2">
                      <Input
                        type="email"
                        value={guestInput}
                        placeholder="partner@community.in"
                        onChange={(e) => setGuestInput(e.target.value)}
                        onKeyDown={(e) => {
                          if (e.key === 'Enter') {
                            e.preventDefault();
                            addGuestEmail();
                          }
                        }}
                      />
                      <Button type="button" variant="outline" onClick={addGuestEmail}>
                        <Plus className="h-4 w-4" /> Add
                      </Button>
                    </div>
                  </div>
                )}
              </section>
            )}

            {/* ON THE WEBSITE, PHOTOS, DM NOTES & TOURNAMENT */}
            <section id="event-sec-website" className="space-y-4 pt-5 border-t border-[#E8DECF] scroll-mt-4">
              <h2 className="fr-lbl">On the website</h2>

              <div className="fr-card px-4">
                <SwitchRow
                  title="Show on the website"
                  description={form.is_published ? 'Live on boardgamecompany.in/calendar' : 'Draft until you switch this on'}
                  checked={!!form.is_published}
                  onCheckedChange={(c) => set('is_published', c)}
                />
              </div>

              {field(
                'google_photos_url',
                'Photo album link (optional)',
                (
                  <Input
                    type="url"
                    inputMode="url"
                    placeholder="https://photos.app.goo.gl/…"
                    value={form.google_photos_url || ''}
                    onChange={(e) => set('google_photos_url', e.target.value)}
                    className="h-11"
                  />
                ),
                'In Google Photos, tap Share → Create link and paste it here. Shown on /photos once published.',
              )}

              {field(
                'llm_notes',
                'Notes for the Instagram bot (optional)',
                (
                  <Textarea
                    rows={3}
                    placeholder="Anything people ask about in DMs (e.g. BYOB, wheelchair access, kid-friendly until 8pm)."
                    value={form.llm_notes || ''}
                    onChange={(e) => set('llm_notes', e.target.value)}
                  />
                ),
                botKnowsLittle
                  ? 'This event has no description, choices or notes, so the bot can only give its date, place and price.'
                  : 'The bot and AI assistants already know the date, place, price and spots left.',
              )}
              {linkWarning(form.llm_notes, 'Anyone who messages the bot')}
              {mode === 'edit' && id && <BotEventPreview eventId={id} unsaved={dirty} />}

              {mode === 'edit' && id && tournamentsLoaded && (
                tournaments.length === 0 ? (
                  <div className="fr-card p-4 flex items-center justify-between gap-3">
                    <div className="min-w-0">
                      <div className="text-[15px] font-semibold text-[#1A1A1A] flex items-center gap-1.5">
                        <Trophy className="h-4 w-4 text-[#9A3F05] shrink-0" />
                        Tournament
                      </div>
                      <p className="text-[13px] text-[#5E574C] mt-0.5">
                        Run a tournament using this event’s confirmed attendees.
                      </p>
                    </div>
                    <Button asChild variant="outline" size="sm" className="shrink-0">
                      <Link to={`/tournaments/new?event=${id}`}>Create tournament</Link>
                    </Button>
                  </div>
                ) : tournaments.length === 1 ? (
                  <div className="fr-card p-4 flex items-center justify-between gap-3">
                    <div className="min-w-0">
                      <div className="text-[15px] font-semibold text-[#1A1A1A] flex items-center gap-1.5 min-w-0">
                        <Trophy className="h-4 w-4 text-[#9A3F05] shrink-0" />
                        <span className="truncate">{tournaments[0].name}</span>
                      </div>
                      <div className="flex items-center gap-2 mt-1.5 flex-wrap">
                        <TournamentStatusBadge status={tournaments[0].status} />
                        <span className="text-[13px] text-[#5E574C]">
                          {TOURNAMENT_FORMAT_META[tournaments[0].format]?.label ?? tournaments[0].format}
                        </span>
                      </div>
                    </div>
                    <Button asChild variant="outline" size="sm" className="shrink-0">
                      <Link to={`/tournaments/${tournaments[0].id}`}>Open tournament</Link>
                    </Button>
                  </div>
                ) : (
                  <div className="fr-card p-4 space-y-2.5">
                    <div className="text-[15px] font-semibold text-[#1A1A1A] flex items-center gap-1.5">
                      <Trophy className="h-4 w-4 text-[#9A3F05] shrink-0" />
                      Tournaments ({tournaments.length})
                    </div>
                    <div className="divide-y divide-[#F0E8DC]">
                      {tournaments.map((t) => (
                        <div
                          key={t.id}
                          className="py-2.5 first:pt-0 last:pb-0 flex items-center justify-between gap-3"
                        >
                          <div className="min-w-0">
                            <div className="text-[15px] font-semibold text-[#1A1A1A] truncate">{t.name}</div>
                            <div className="flex items-center gap-2 mt-1 flex-wrap">
                              <TournamentStatusBadge status={t.status} />
                              <span className="text-[13px] text-[#5E574C]">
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
            </section>

            {/* DELETE */}
            {showDeleteSection && (
              <section className="space-y-3 pt-5 border-t border-[#E8DECF]">
                <h2 className="fr-lbl">Delete</h2>
                <div className="fr-card border-[#E9B4B4] p-4 space-y-3">
                  {deletable.allowed ? (
                    <>
                      <p className="text-[14px] text-[#3B362F] leading-relaxed">
                        {form.name || 'This event'} is a draft with no bookings, so it can still be deleted. Its drop-offs and partner access go with it.
                      </p>
                      <Button
                        type="button"
                        variant="destructive"
                        size="sm"
                        onClick={() => setAskDelete(true)}
                        disabled={saving}
                      >
                        <Trash2 className="h-4 w-4" /> Delete this draft
                      </Button>
                    </>
                  ) : (
                    <p className="text-[14px] text-[#5E574C]">
                      {justUnpublished ? 'Save this change first, then you can delete the draft.' : deletable.reason}
                    </p>
                  )}
                </div>
              </section>
            )}
          </div>
        )}
      </FormDrawer>

      <Dialog open={!!askInvites} onOpenChange={(o) => { if (!o) setAskInvites(null); }}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>
              {askInvites?.invite.people
                ? `Email ${peopleCount(askInvites.invite.people)}?`
                : 'Some people can’t be invited'}
            </DialogTitle>
          </DialogHeader>
          <div className="text-[14px] text-[#5E574C] space-y-2 leading-relaxed">
            {!!askInvites?.invite.people && (
              <p>
                {initial.is_online
                  ? 'Everyone confirmed gets an updated calendar invite from Google with these changes.'
                  : 'This event is moving online. Everyone confirmed gets a calendar invite from Google.'}
                {!form.join_url?.trim() && ' There’s no joining link yet, so the invite will say it’s coming.'}
              </p>
            )}
            {offerQuiet && (
              <p>
                If you save without emailing, Google Calendar still updates for them. People who use Outlook or another calendar won’t see the change.
              </p>
            )}
            {!!askInvites?.invite.missing_email.length && (
              <p className="text-[#78350F] font-medium">
                No email saved for {askInvites.invite.missing_email.map((b) => b.name).join(', ')}. Add one on their booking, or they won’t get the link.
              </p>
            )}
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={() => setAskInvites(null)}>Go back</Button>
            {offerQuiet && <Button variant="outline" onClick={() => answerInvites('quiet')}>Save without emailing</Button>}
            <Button onClick={() => answerInvites('email')}>
              {askInvites?.invite.people ? 'Save and send' : 'Save anyway'}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <Dialog open={askDelete} onOpenChange={(o) => { if (!o && !deleting) setAskDelete(false); }}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Delete “{form.name || 'this event'}”?</DialogTitle>
          </DialogHeader>
          <div className="text-[14px] text-[#5E574C] space-y-2 leading-relaxed">
            <p>The draft and everything set up on it goes for good. This can’t be undone.</p>
            {!!deletable?.leads && (
              <p>
                {deletable.leads === 1
                  ? '1 person started booking and left their phone number — that will be deleted too.'
                  : `${deletable.leads} people started booking and left their phone numbers — those will be deleted too.`}
              </p>
            )}
            {!!deletable?.guest_admins && (
              <p>
                {deletable.guest_admins === 1
                  ? '1 partner admin will lose access to this event.'
                  : `${deletable.guest_admins} partner admins will lose access to this event.`}
              </p>
            )}
            <p>No one has booked a seat, so nobody is affected.</p>
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={() => setAskDelete(false)} disabled={deleting}>Keep it</Button>
            <Button variant="destructive" onClick={remove} disabled={deleting}>
              {deleting ? 'Deleting…' : 'Delete draft'}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  );
}
