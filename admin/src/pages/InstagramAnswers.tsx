import { useCallback, useEffect, useRef, useState } from 'react';
import { ArrowDown, ArrowUp, Plus } from 'lucide-react';
import { toast } from 'sonner';
import { ConfirmDialog } from '@/components/ConfirmDialog';
import { FormDrawer } from '@/components/FormDrawer';
import { InstagramHeader, TypedPriceWarning } from '@/components/InstagramNav';
import { StatusChip } from '@/components/fr';
import { Button } from '@/components/ui/button';
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from '@/components/ui/dropdown-menu';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Switch } from '@/components/ui/switch';
import { Textarea } from '@/components/ui/textarea';
import { ApiError, fetchAdmin, showApiError } from '@/lib/api';
import { ANSWER_ACTIONS, hasTypedPrice, PLACEHOLDERS, readable, type AnswerAction, type InstagramAnswer } from '@/lib/instagram';
import { useRevalidate } from '@/lib/revalidate';
import { cn } from '@/lib/utils';

const API = '/api/admin/instagram/answers';
const actionLabel = (a: AnswerAction) => ANSWER_ACTIONS.find((x) => x.value === a)!.label;

interface Form { title: string; asks: string; action: AnswerAction; answer: string }

function AnswerDrawer({ answer, onClose, onSaved }: {
  answer: InstagramAnswer | null;
  onClose: () => void;
  onSaved: (list: InstagramAnswer[]) => void;
}) {
  const [start] = useState<Form>(() => ({
    title: answer?.title ?? '', asks: (answer?.asks ?? []).join('\n'), action: answer?.action ?? 'answer', answer: answer?.answer ?? '',
  }));
  const [form, setForm] = useState(start);
  const [saving, setSaving] = useState(false);
  const [askDelete, setAskDelete] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const box = useRef<HTMLTextAreaElement>(null);
  const set = (patch: Partial<Form>) => { setForm((f) => ({ ...f, ...patch })); setError(null); };

  /** At the cursor, or at the end if they haven't clicked in. */
  function insert(token: string) {
    const el = box.current;
    const [from, to] = el ? [el.selectionStart, el.selectionEnd] : [form.answer.length, form.answer.length];
    set({ answer: form.answer.slice(0, from) + token + form.answer.slice(to) });
    requestAnimationFrame(() => { el?.focus(); el?.setSelectionRange(from + token.length, from + token.length); });
  }

  async function submit(path: string, init: RequestInit, done: string) {
    setSaving(true);
    try {
      const { answers } = await fetchAdmin<{ answers: InstagramAnswer[] }>(`${API}${path}`, init);
      toast.success(done);
      onSaved(answers);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'That didn’t save. Try again.');
      setSaving(false);
    }
  }

  function save() {
    if (!form.title.trim()) return setError('Give it a topic, like “Parking”.');
    if (form.action !== 'hand_off' && !form.answer.trim()) return setError('Write what the bot should say, or choose “Always hand off”.');
    const body = { title: form.title, asks: form.asks.split('\n'), action: form.action, answer: form.answer };
    return answer
      ? submit(`/${answer.id}`, { method: 'PATCH', body: JSON.stringify({ ...body, version: answer.version }) }, 'Saved')
      : submit('', { method: 'POST', body: JSON.stringify(body) }, 'Added');
  }

  return (
    <>
      <FormDrawer
        open
        title={answer ? 'Edit answer' : 'New answer'}
        subtitle="The bot puts this in its own words, in the language they wrote in."
        dirty={JSON.stringify(form) !== JSON.stringify(start)}
        saving={saving}
        onCancel={onClose}
        onSave={save}
        errorMessage={error}
        extraFooter={answer ? <Button type="button" variant="destructive" size="sm" disabled={saving} onClick={() => setAskDelete(true)}>Delete</Button> : undefined}
      >
        <div className="space-y-1.5">
          <Label htmlFor="answer-title">Topic</Label>
          <Input id="answer-title" value={form.title} maxLength={80} placeholder="e.g. Parking" onChange={(e) => set({ title: e.target.value })} className="h-11 bg-white" />
        </div>

        <div className="space-y-1.5">
          <Label htmlFor="answer-asks">How people ask it</Label>
          <Textarea id="answer-asks" rows={3} value={form.asks} placeholder={'Is there parking?\nWhere do I park?'} onChange={(e) => set({ asks: e.target.value })} />
          <p className="text-[13px] text-[#5E574C]">One question per line, in the words people really use.</p>
        </div>

        <div className="space-y-1.5">
          <Label id="answer-action">What the bot does</Label>
          <div role="radiogroup" aria-labelledby="answer-action" className="fr-card overflow-hidden divide-y divide-[#F0E8DC]">
            {ANSWER_ACTIONS.map((a) => {
              const on = form.action === a.value;
              return (
                <button
                  key={a.value} type="button" role="radio" aria-checked={on} onClick={() => set({ action: a.value })}
                  className={cn('w-full text-left px-4 py-3 flex items-start gap-3 cursor-pointer', on ? 'bg-[#FFF4EA]' : 'hover:bg-[#FBF7F1]')}
                >
                  <span className={cn('mt-0.5 size-5 shrink-0 rounded-full border-2 border-[#1A1A1A] bg-white', on && 'border-[6px]')} aria-hidden="true" />
                  <span>
                    <span className="block text-[15px] font-semibold text-[#1A1A1A]">{a.label}</span>
                    <span className="block text-[13px] text-[#5E574C]">{a.hint}</span>
                  </span>
                </button>
              );
            })}
          </div>
        </div>

        {form.action !== 'hand_off' && (
          <div className="space-y-1.5">
            <div className="flex items-center justify-between gap-2">
              <Label htmlFor="answer-text">What to say</Label>
              <DropdownMenu>
                <DropdownMenuTrigger asChild>
                  <Button type="button" size="sm" variant="outline"><Plus className="h-4 w-4" />Insert</Button>
                </DropdownMenuTrigger>
                {/* Focus stays with the text box, where the insert just happened. */}
                <DropdownMenuContent align="end" onCloseAutoFocus={(e) => e.preventDefault()}>
                  {PLACEHOLDERS.map((p) => (
                    <DropdownMenuItem key={p.token} className="min-h-11" onSelect={() => insert(p.token)}>{p.label}</DropdownMenuItem>
                  ))}
                </DropdownMenuContent>
              </DropdownMenu>
            </div>
            <Textarea id="answer-text" ref={box} rows={5} maxLength={1000} value={form.answer} onChange={(e) => set({ answer: e.target.value })} />
            {hasTypedPrice(form.answer)
              ? <TypedPriceWarning />
              : <p className="text-[13px] text-[#5E574C]">Use Insert for links and numbers, so they stay up to date.</p>}
          </div>
        )}
      </FormDrawer>
      <ConfirmDialog
        open={askDelete}
        title={`Delete “${answer?.title}”?`}
        description="The bot stops using this answer. To pause it instead, switch it off in the list."
        confirmLabel="Delete"
        cancelLabel="Keep"
        destructive
        onConfirm={() => { setAskDelete(false); submit(`/${answer!.id}`, { method: 'DELETE' }, 'Deleted'); }}
        onCancel={() => setAskDelete(false)}
      />
    </>
  );
}

export default function InstagramAnswers() {
  const [answers, setAnswers] = useState<InstagramAnswer[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [editing, setEditing] = useState<InstagramAnswer | 'new' | null>(null);
  const [saving, setSaving] = useState(false);

  const load = useCallback(async () => {
    try {
      setAnswers((await fetchAdmin<{ answers: InstagramAnswer[] }>(API)).answers);
      setError(null);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Couldn’t load the answers. Check your connection and try again.');
    }
  }, []);
  useEffect(() => { load(); }, [load]);
  useRevalidate(load);

  async function change(path: string, init: RequestInit) {
    setSaving(true);
    try {
      setAnswers((await fetchAdmin<{ answers: InstagramAnswer[] }>(`${API}${path}`, init)).answers);
    } catch (err) {
      showApiError(err);
      load();
    } finally {
      setSaving(false);
    }
  }
  function move(index: number, by: -1 | 1) {
    const ids = answers!.map((a) => a.id);
    [ids[index], ids[index + by]] = [ids[index + by], ids[index]];
    change('/order', { method: 'PUT', body: JSON.stringify({ ids }) });
  }

  return (
    <div className="space-y-5 max-w-[760px]">
      <InstagramHeader
        title="Answers"
        subtitle="What the bot says, and what it leaves to you. Events, prices, spots and Guild plans are read live, so they don’t go here."
        actions={<Button type="button" onClick={() => setEditing('new')}><Plus className="h-4 w-4" />Add answer</Button>}
      />
      {error && (
        <div role="alert" className="fr-card p-4 flex flex-wrap items-center justify-between gap-3 text-[#991B1B]">
          {error}
          <Button type="button" size="sm" variant="outline" onClick={load}>Try again</Button>
        </div>
      )}
      {!answers && !error && <div className="h-72 fr-card animate-pulse" />}
      {answers?.length === 0 && (
        <div className="fr-card p-8 text-center text-[#5E574C]">No answers yet. The bot still knows your events, prices and library.</div>
      )}
      {answers && answers.length > 0 && (
        <ul className="fr-card divide-y divide-[#F0E8DC]">
          {answers.map((a, i) => (
            <li key={a.id} className="p-4 flex items-start gap-3">
              <button type="button" onClick={() => setEditing(a)} className="min-w-0 flex-1 text-left space-y-1 cursor-pointer group">
                <span className="flex flex-wrap items-center gap-2">
                  <span className={cn('text-[16px] font-semibold group-hover:underline underline-offset-2', a.is_enabled ? 'text-[#1A1A1A]' : 'text-[#5E574C]')}>{a.title}</span>
                  <StatusChip tone={a.action === 'hand_off' ? 'pending' : a.action === 'answer' ? 'teal' : 'neutral'}>{actionLabel(a.action)}</StatusChip>
                </span>
                {a.action !== 'hand_off' && a.answer && <span className="block text-[14px] text-[#5E574C] line-clamp-2">{readable(a.answer)}</span>}
                {a.action === 'hand_off' && a.asks[0] && <span className="block text-[14px] text-[#5E574C] line-clamp-1">e.g. “{a.asks[0]}”</span>}
                {a.answer && a.action !== 'hand_off' && hasTypedPrice(a.answer) && (
                  <span className="block text-[14px] text-[#78350F] font-medium">Has a typed price or plan name, which won’t update.</span>
                )}
              </button>
              <div className="flex flex-col items-end gap-2 shrink-0">
                <Switch
                  checked={a.is_enabled} disabled={saving} aria-label={`Use “${a.title}”`}
                  onCheckedChange={(is_enabled) => change(`/${a.id}`, { method: 'PATCH', body: JSON.stringify({ is_enabled, version: a.version }) })}
                />
                <div className="flex">
                  <Button type="button" size="icon-sm" variant="ghost" disabled={saving || i === 0} aria-label={`Move “${a.title}” up`} onClick={() => move(i, -1)}><ArrowUp /></Button>
                  <Button type="button" size="icon-sm" variant="ghost" disabled={saving || i === answers.length - 1} aria-label={`Move “${a.title}” down`} onClick={() => move(i, 1)}><ArrowDown /></Button>
                </div>
              </div>
            </li>
          ))}
        </ul>
      )}
      {editing && (
        <AnswerDrawer
          answer={editing === 'new' ? null : editing}
          onClose={() => setEditing(null)}
          onSaved={(list) => { setAnswers(list); setEditing(null); }}
        />
      )}
    </div>
  );
}
