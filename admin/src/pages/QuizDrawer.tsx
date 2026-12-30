import { useEffect, useMemo, useState } from 'react';
import { useNavigate, useParams, useSearchParams } from 'react-router-dom';
import { FormDrawer } from '@/components/FormDrawer';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { Switch } from '@/components/ui/switch';
import { fetchAdmin, showApiError } from '@/lib/api';
import { formatEventDateLabel } from '@/lib/eventDate';
import { LOOKS, readNumber, type PlayAs, type QuizLook } from '@/lib/quizProtocol';
import type { QuizFull } from '@/lib/quizzes';
import type { Event } from '@/lib/types';
import { cn } from '@/lib/utils';
import { toast } from 'sonner';

const NO_EVENT = 'none';
const SWATCH: Record<QuizLook, { ground: string; strip: string }> = {
  felt: { ground: '#1E4D45', strip: '#173C36' }, lights_down: { ground: '#1A1A1A', strip: '#2A2722' },
  sunset: { ground: '#F47B20', strip: '#FFD166' }, daylight: { ground: '#FFF1CF', strip: '#FFD166' },
};

interface Form { name: string; event_id: string; theme: string; look: QuizLook; play_as: PlayAs; question_on_phones: boolean; tie: { prompt: string; answer: string; unit: string } }
const BLANK: Form = { name: '', event_id: NO_EVENT, theme: '', look: 'felt', play_as: 'teams', question_on_phones: true, tie: { prompt: '', answer: '', unit: '' } };
/** On a call everyone is on their own. In a room they sit in teams. */
const usualFor = (e: { is_online?: boolean | null } | undefined): PlayAs => (e?.is_online ? 'solo' : 'teams');
const PLAY_AS: Array<{ key: PlayAs; label: string; hint: string }> = [
  { key: 'teams', label: 'In teams', hint: 'They pick a team on their phones. One answer each.' },
  { key: 'solo', label: 'Everyone for themselves', hint: 'Best on a call, or for a small group.' },
];

/** New quiz, or the name, event, theme and look of one that exists. */
export default function QuizDrawer({ mode }: { mode: 'create' | 'edit' }) {
  const { id } = useParams();
  const [params] = useSearchParams();
  const navigate = useNavigate();
  const [events, setEvents] = useState<Event[]>([]);
  const [saved, setSaved] = useState<Form>(BLANK);
  const [form, setForm] = useState<Form>(BLANK);
  const [saving, setSaving] = useState(false);
  const [showErrors, setShowErrors] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // Follows the event until someone chooses.
  const [chosePlay, setChosePlay] = useState(mode === 'edit');
  const set = (change: Partial<Form>) => setForm((f) => ({ ...f, ...change }));

  useEffect(() => {
    fetchAdmin<{ events: Event[] }>('/api/admin/events').then(({ events: all }) => {
      const upcoming = all.filter((e) => Date.parse(e.ends_at ?? e.date) >= Date.now()).sort((a, b) => Date.parse(a.date) - Date.parse(b.date));
      setEvents(upcoming);
      const wanted = params.get('event');
      const match = mode === 'create' ? all.find((e) => e.id === wanted) : undefined;
      if (match) {
        if (!upcoming.includes(match)) setEvents([match, ...upcoming]);
        setForm((f) => ({ ...f, event_id: match.id, name: f.name || match.name, play_as: usualFor(match) }));
      }
    }).catch(showApiError);
  }, [mode, params]);

  useEffect(() => {
    if (mode !== 'edit' || !id) return;
    fetchAdmin<{ quiz: QuizFull }>(`/api/admin/quizzes/${id}`).then(({ quiz }) => {
      const now: Form = { name: quiz.name, event_id: quiz.event_id ?? NO_EVENT, theme: quiz.theme ?? '', look: quiz.look, play_as: quiz.play_as, question_on_phones: quiz.question_on_phones, tie: { prompt: quiz.tie_break?.prompt ?? '', answer: quiz.tie_break?.answer ?? '', unit: quiz.tie_break?.unit ?? '' } };
      setSaved(now);
      setForm(now);
      // A past event isn't in the upcoming list, but has to stay picked.
      if (quiz.event) setEvents((list) => (list.some((e) => e.id === quiz.event!.id) ? list : [quiz.event as unknown as Event, ...list]));
    }).catch(showApiError);
  }, [mode, id]);

  const event = events.find((e) => e.id === form.event_id);
  const nameError = form.name.trim() ? null : 'Give the quiz a name.';
  const tieStarted = !!(form.tie.prompt.trim() || form.tie.answer.trim());
  const tieError = !tieStarted ? null : !form.tie.prompt.trim() ? 'Write the question, or clear the number.' : readNumber(form.tie.answer) === null ? 'The answer has to be a number.' : null;
  const dirty = useMemo(() => JSON.stringify(form) !== JSON.stringify(saved), [form, saved]);
  const back = mode === 'edit' ? `/events/quizzes/${id}` : '/events/quizzes';

  async function save() {
    setShowErrors(true);
    if (nameError || tieError) return;
    setSaving(true);
    setError(null);
    const { tie, ...rest } = form;
    const body = JSON.stringify({ ...rest, name: form.name.trim(), event_id: form.event_id === NO_EVENT ? null : form.event_id, ...(mode === 'edit' ? { tie_break: tieStarted ? tie : null } : {}) });
    try {
      if (mode === 'edit') {
        await fetchAdmin(`/api/admin/quizzes/${id}`, { method: 'PATCH', body });
        toast.success('Saved');
        navigate(back, { replace: true });
      } else {
        const created = await fetchAdmin<{ id: string }>('/api/admin/quizzes', { method: 'POST', body });
        navigate(`/events/quizzes/${created.id}?add=1`, { replace: true });
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not save.');
    } finally {
      setSaving(false);
    }
  }

  return (
    <FormDrawer
      open title={mode === 'edit' ? 'Theme and details' : 'New quiz'} dirty={dirty} saving={saving} saveLabel={mode === 'edit' ? 'Save' : 'Create quiz'}
      onCancel={() => navigate(back)} onSave={save} errorCount={showErrors ? Number(!!nameError) + Number(!!tieError) : 0} errorMessage={error}
    >
      <div className="space-y-1.5">
        <Label htmlFor="quiz-event">Event</Label>
        <Select value={form.event_id} onValueChange={(v) => {
          const picked = events.find((e) => e.id === v);
          const old = event?.name;
          // Follow the event's name until someone types their own.
          set({ event_id: v, ...(picked && (!form.name.trim() || form.name === old) ? { name: picked.name } : {}), ...(picked && !chosePlay ? { play_as: usualFor(picked) } : {}) });
        }}>
          <SelectTrigger id="quiz-event" className="h-11"><SelectValue /></SelectTrigger>
          <SelectContent>
            <SelectItem value={NO_EVENT}>Not on an event yet</SelectItem>
            {events.map((e) => <SelectItem key={e.id} value={e.id}>{e.name} · {formatEventDateLabel(e)}</SelectItem>)}
          </SelectContent>
        </Select>
      </div>
      <div className="space-y-1.5">
        <Label htmlFor="quiz-name" className={showErrors && nameError ? 'text-[#991B1B]' : undefined}>Quiz name</Label>
        <Input id="quiz-name" className="h-11" maxLength={120} value={form.name} onChange={(e) => set({ name: e.target.value })} placeholder="e.g. Side Quest: Quiz Night" />
        {showErrors && nameError && <p className="text-[14px] text-[#991B1B]">{nameError}</p>}
      </div>
      <div className="space-y-1.5">
        <Label htmlFor="quiz-theme">Theme (optional)</Label>
        <Input id="quiz-theme" className="h-11" maxLength={120} value={form.theme} onChange={(e) => set({ theme: e.target.value })} placeholder="e.g. Around the World in 80 Games" />
        <p className="text-[14px] text-[#5E574C]">Shown on the big screen all night.</p>
      </div>
      <fieldset className="space-y-2">
        <legend className="text-[15px] font-semibold mb-2">Who plays</legend>
        <div className="grid sm:grid-cols-2 gap-3">
          {PLAY_AS.map((o) => (
            <button key={o.key} type="button" aria-pressed={form.play_as === o.key} onClick={() => { setChosePlay(true); set({ play_as: o.key }); }}
              className={cn('text-left rounded-[12px] p-3 border bg-white cursor-pointer', form.play_as === o.key ? 'border-[#1A1A1A] ring-2 ring-[#1A1A1A]' : 'border-[#E8DECF] hover:bg-[#FBF7F1]')}>
              <span className="block font-semibold text-[15px]">{o.label}</span><span className="block text-[14px] text-[#5E574C] leading-snug">{o.hint}</span>
            </button>
          ))}
        </div>
      </fieldset>
      <fieldset className="space-y-2">
        <legend className="text-[15px] font-semibold mb-2">Look</legend>
        <div className="grid grid-cols-2 gap-3">
          {LOOKS.map((l) => {
            const on = form.look === l.key;
            return (
              <button key={l.key} type="button" aria-pressed={on} onClick={() => set({ look: l.key })}
                className={cn('flex flex-col text-left rounded-[14px] p-2 border bg-white cursor-pointer', on ? 'border-[#1A1A1A] ring-2 ring-[#1A1A1A]' : 'border-[#E8DECF] hover:bg-[#FBF7F1]')}>
                <span aria-hidden="true" className="block w-full rounded-[9px] overflow-hidden" style={{ background: SWATCH[l.key].ground }}>
                  <span className="block mx-3 mt-3 h-7 rounded-[6px] bg-[#FFF8E7] border-2 border-[#1A1A1A]" />
                  <span className="mx-3 mt-1.5 mb-2.5 grid grid-cols-2 gap-1.5">
                    <span className="h-3.5 rounded-[4px] bg-[#FFF8E7] border-2 border-[#1A1A1A]" /><span className="h-3.5 rounded-[4px] bg-[#FFF8E7] border-2 border-[#1A1A1A]" />
                  </span>
                  <span className="block h-3" style={{ background: SWATCH[l.key].strip }} />
                </span>
                <span className="block font-semibold text-[15px] mt-2">{l.label}</span>
                <span className="block text-[14px] text-[#5E574C] leading-snug">{l.hint}</span>
              </button>
            );
          })}
        </div>
      </fieldset>
      <div className="fr-card p-4 flex items-center justify-between gap-4">
        <div>
          <Label htmlFor="quiz-phones" className="text-[15px]">Show every question on phones</Label>
          <p className="text-[14px] text-[#5E574C] leading-snug mt-0.5">
            {event?.is_online ? 'Always on for online events, because video calls run a second or two behind.' : 'Turn off to keep eyes on the big screen for buzzer and out-loud rounds.'}
          </p>
        </div>
        <Switch id="quiz-phones" checked={event?.is_online ? true : form.question_on_phones} disabled={event?.is_online} onCheckedChange={(v) => set({ question_on_phones: v })} />
      </div>
      {mode === 'edit' && (
        <fieldset className="fr-card p-4 space-y-3">
          <legend className="sr-only">Tie-break</legend>
          <div><p className="text-[15px] font-semibold">Your own tie-break question (optional)</p><p className="text-[14px] text-[#5E574C] leading-snug mt-0.5">For when it ends level. The closest number wins. Leave it empty and we’ll use one of ours.</p></div>
          <div className="space-y-1.5"><Label htmlFor="tie-q">Question</Label><Input id="tie-q" className="h-11" maxLength={300} placeholder="e.g. How many games are in our library?" value={form.tie.prompt} onChange={(e) => set({ tie: { ...form.tie, prompt: e.target.value } })} /></div>
          <div className="grid grid-cols-2 gap-3">
            <div className="space-y-1.5"><Label htmlFor="tie-a">The number</Label><Input id="tie-a" className="h-11" inputMode="decimal" maxLength={40} value={form.tie.answer} onChange={(e) => set({ tie: { ...form.tie, answer: e.target.value } })} /></div>
            <div className="space-y-1.5"><Label htmlFor="tie-u">Counted in</Label><Input id="tie-u" className="h-11" maxLength={20} placeholder="e.g. games" value={form.tie.unit} onChange={(e) => set({ tie: { ...form.tie, unit: e.target.value } })} /></div>
          </div>
          {showErrors && tieError && <p className="text-[14px] text-[#991B1B]">{tieError}</p>}
        </fieldset>
      )}
    </FormDrawer>
  );
}
