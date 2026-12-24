import { useCallback, useEffect, useState, type ReactNode } from 'react';
import { useSearchParams } from 'react-router-dom';
import { toast } from 'sonner';
import { ConfirmDialog } from '@/components/ConfirmDialog';
import { InstagramHeader, TypedPriceWarning } from '@/components/InstagramNav';
import { FilterPills } from '@/components/fr';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Switch } from '@/components/ui/switch';
import { Textarea } from '@/components/ui/textarea';
import { ApiError, fetchAdmin, showApiError } from '@/lib/api';
import {
  adminName, CONNECT_RESULTS, hasTypedPrice, MODE_LABELS,
  type BotMode, type InstagramSettings as Settings, type InstagramSettingsPayload,
} from '@/lib/instagram';
import { useRevalidate } from '@/lib/revalidate';
import { cn } from '@/lib/utils';

const API = '/api/admin/instagram';

const MODES: Array<{ value: BotMode; text: string }> = [
  { value: 'off', text: 'New DMs are saved, but the bot doesn’t reply or tell anyone.' },
  { value: 'draft', text: 'The bot writes replies. They wait in Drafts until someone sends them.' },
  { value: 'live', text: 'The bot answers new DMs on its own, and leaves the rest to you.' },
];

function Section({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section className="space-y-2.5">
      <h2 className="sg text-[20px] font-bold text-[#1A1A1A]">{title}</h2>
      <div className="fr-card divide-y divide-[#F0E8DC]">{children}</div>
    </section>
  );
}

function Row({ title, hint, children }: { title: string; hint?: string; children: ReactNode }) {
  return (
    <div className="p-4 space-y-2.5">
      <div>
        <h3 className="text-[16px] font-semibold text-[#1A1A1A]">{title}</h3>
        {hint && <p className="text-[14px] text-[#5E574C] leading-snug">{hint}</p>}
      </div>
      {children}
    </div>
  );
}

/** One tap saves. A value set elsewhere that isn't in the list still shows. */
function Choice({ label, value, options, format, onChange }: {
  label: string; value: number; options: number[]; format: (n: number) => string; onChange: (n: number) => void;
}) {
  const all = [...new Set([...options, value])].sort((a, b) => a - b);
  return (
    <FilterPills
      ariaLabel={label}
      className="flex-wrap"
      value={String(value)}
      onChange={(v) => { if (Number(v) !== value) onChange(Number(v)); }}
      options={all.map((n) => ({ value: String(n), label: format(n) }))}
    />
  );
}

/** Text saves on its own button, so nothing half-typed goes live. */
function TextSetting({ label, saved, maxLength, multiline, saving, warnPrices, onSave }: {
  label: string; saved: string; maxLength: number; multiline?: boolean; saving: boolean; warnPrices?: boolean;
  onSave: (text: string) => Promise<boolean>;
}) {
  const [typed, setTyped] = useState<string | null>(null);
  const text = typed ?? saved;
  const Field = multiline ? Textarea : Input;
  return (
    <div className="space-y-2">
      <Field
        aria-label={label}
        value={text}
        maxLength={maxLength}
        onChange={(e: { target: { value: string } }) => setTyped(e.target.value)}
        className={cn('bg-white border-[#CDBFA9]', !multiline && 'h-11')}
      />
      {warnPrices && hasTypedPrice(text) && <TypedPriceWarning />}
      {typed !== null && typed.trim() !== saved && (
        <div className="flex gap-2">
          <Button type="button" size="sm" disabled={saving} onClick={async () => { if (await onSave(text)) setTyped(null); }}>Save</Button>
          <Button type="button" size="sm" variant="outline" onClick={() => setTyped(null)}>Undo</Button>
        </div>
      )}
    </div>
  );
}

function AlertEmails({ emails, saving, onSave }: { emails: string[]; saving: boolean; onSave: (next: string[]) => Promise<boolean> }) {
  const [typed, setTyped] = useState('');
  return (
    <div className="space-y-2">
      {emails.length > 0 && (
        <ul className="flex flex-wrap gap-2">
          {emails.map((email) => (
            <li key={email} className="inline-flex items-center gap-1 rounded-full bg-[#F5EFE5] pl-3 pr-1 min-h-[40px] text-[15px] [overflow-wrap:anywhere]">
              {email}
              <Button type="button" size="xs" variant="ghost" disabled={saving} aria-label={`Remove ${email}`} onClick={() => onSave(emails.filter((e) => e !== email))}>
                Remove
              </Button>
            </li>
          ))}
        </ul>
      )}
      <form
        className="flex gap-2"
        onSubmit={async (e) => {
          e.preventDefault();
          if (typed.trim() && await onSave([...emails, typed.trim()])) setTyped('');
        }}
      >
        <Input
          type="email" inputMode="email" aria-label="Add an email" placeholder="name@example.com" value={typed}
          onChange={(e) => setTyped(e.target.value)} className="h-11 bg-white border-[#CDBFA9]"
        />
        <Button type="submit" variant="outline" disabled={saving || !typed.trim()}>Add</Button>
      </form>
    </div>
  );
}

const plural = (n: number, unit: string) => `${n} ${unit}${n === 1 ? '' : 's'}`;
const hours = (n: number) => (n >= 48 && n % 24 === 0 ? plural(n / 24, 'day') : plural(n, 'hour'));

export default function InstagramSettings() {
  const [data, setData] = useState<InstagramSettingsPayload | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [confirm, setConfirm] = useState<'live' | 'disconnect' | null>(null);
  const [params, setParams] = useSearchParams();
  const [result, setResult] = useState(() => CONNECT_RESULTS[params.get('instagram') ?? '']);

  // Taken out of the address, so a reload doesn't say it again.
  useEffect(() => {
    if (params.has('instagram')) setParams({}, { replace: true });
  }, [params, setParams]);

  const load = useCallback(async () => {
    try {
      setData(await fetchAdmin<InstagramSettingsPayload>(`${API}/settings`));
      setError(null);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Couldn’t load the settings. Check your connection and try again.');
    }
  }, []);
  useEffect(() => { load(); }, [load]);
  useRevalidate(load);

  async function save(patch: Partial<Settings>, done = 'Saved'): Promise<boolean> {
    setSaving(true);
    try {
      const next = await fetchAdmin<InstagramSettingsPayload>(`${API}/settings`, {
        method: 'PATCH',
        // Off goes through whatever else changed, so an old page can always stop the bot.
        body: JSON.stringify(patch.mode === 'off' ? { mode: 'off' } : { ...patch, version: data?.settings.version }),
      });
      setData(next);
      toast.success(done);
      return true;
    } catch (err) {
      showApiError(err);
      if (err instanceof ApiError && err.status === 409) load();
      return false;
    } finally {
      setSaving(false);
    }
  }

  const setMode = (mode: BotMode) => save({ mode }, mode === 'off' ? 'The bot is off' : `The bot is in ${MODE_LABELS[mode]} mode`);

  async function connect() {
    setSaving(true);
    try {
      const { url } = await fetchAdmin<{ url: string }>(`${API}/connect`, { method: 'POST' });
      window.location.assign(url);
    } catch (err) {
      showApiError(err);
      setSaving(false);
    }
  }

  async function disconnect() {
    setConfirm(null);
    setSaving(true);
    try {
      await fetchAdmin(`${API}/disconnect`, { method: 'POST' });
      setResult(CONNECT_RESULTS['']);
      toast.success('Instagram is disconnected and the bot is off');
      await load();
    } catch (err) {
      showApiError(err);
    } finally {
      setSaving(false);
    }
  }

  const s = data?.settings;
  const connection = data?.connection;
  const connected = connection?.status === 'connected';
  const canRun = connected && data?.claude_ready;

  return (
    <div className="space-y-6 max-w-[760px]">
      <InstagramHeader title="Bot settings" subtitle="Changes apply to the next DM." />

      {result && (
        <p role="status" className={cn('rounded-[12px] px-4 py-3 text-[15px] font-medium', result.ok ? 'bg-[#DCFCE7] text-[#14532D]' : 'bg-[#FEF3C7] text-[#78350F]')}>
          {result.text}
        </p>
      )}
      {error && (
        <div role="alert" className="fr-card p-4 flex flex-wrap items-center justify-between gap-3 text-[#991B1B]">
          {error}
          <Button type="button" size="sm" variant="outline" onClick={load}>Try again</Button>
        </div>
      )}
      {!data && !error && <div className="h-72 fr-card animate-pulse" />}

      {s && connection && (
        <>
          <Section title="The bot">
            <div role="radiogroup" aria-label="Bot mode" className="divide-y divide-[#F0E8DC]">
              {MODES.map((m) => {
                const on = s.mode === m.value;
                const blocked = m.value !== 'off' && !on && !canRun;
                return (
                  <button
                    key={m.value}
                    type="button"
                    role="radio"
                    aria-checked={on}
                    disabled={saving || blocked}
                    onClick={() => { if (!on) { if (m.value === 'live') setConfirm('live'); else setMode(m.value); } }}
                    className={cn(
                      'w-full text-left px-4 py-3.5 flex items-start gap-3 min-h-[56px] transition-colors cursor-pointer disabled:cursor-default first:rounded-t-[14px]',
                      on ? 'bg-[#FFF4EA]' : 'hover:bg-[#FBF7F1]', blocked && 'opacity-60 hover:bg-transparent',
                    )}
                  >
                    <span className={cn('mt-0.5 size-5 shrink-0 rounded-full border-2 border-[#1A1A1A] bg-white', on && 'border-[6px]')} aria-hidden="true" />
                    <span>
                      <span className="block text-[16px] font-bold text-[#1A1A1A]">{MODE_LABELS[m.value]}</span>
                      <span className="block text-[14px] text-[#5E574C] leading-snug">{m.text}</span>
                    </span>
                  </button>
                );
              })}
            </div>
            {!canRun && (
              <p className="px-4 py-3 text-[14px] text-[#78350F]">
                {connected
                  ? 'The bot has no Claude key yet, so Draft and Live aren’t available. Ask whoever looks after the website to add it.'
                  : 'Connect Instagram below to use Draft or Live.'}
              </p>
            )}
          </Section>

          <Section title="Instagram account">
            <div className="p-4 flex flex-wrap items-center justify-between gap-3">
              <div className="min-w-0">
                <div className="text-[16px] font-semibold text-[#1A1A1A]">
                  {connected ? `Connected as @${connection.username}`
                    : connection.status === 'needs_reconnect' ? 'Needs reconnecting' : 'Not connected'}
                </div>
                <p className="text-[14px] text-[#5E574C]">
                  {connected
                    ? connection.last_error
                      ? 'The last automatic renewal didn’t work. It tries again every day, or you can reconnect now.'
                      : `Renews automatically.${connection.connected_by ? ` Connected by ${adminName(connection.connected_by)}.` : ''}`
                    : connection.last_error ?? 'You’ll sign in on Instagram as BGC’s own account, then come back here.'}
                </p>
              </div>
              <div className="flex gap-2">
                <Button type="button" variant={connected ? 'outline' : 'default'} disabled={saving} onClick={connect}>
                  {connection.status === 'not_connected' ? 'Connect Instagram' : 'Reconnect'}
                </Button>
                {connected && (
                  <Button type="button" variant="destructive" disabled={saving} onClick={() => setConfirm('disconnect')}>Disconnect</Button>
                )}
              </div>
            </div>
          </Section>

          <Section title="How it sounds">
            <Row title="Tone and style" hint="Written to the bot, as you’d brief a new volunteer. Facts belong in Answers, not here.">
              <TextSetting label="Tone and style" multiline saved={s.voice_notes} maxLength={2000} saving={saving} warnPrices onSave={(voice_notes) => save({ voice_notes })} />
            </Row>
            <Row title="Introduce itself" hint="Added above its first reply in a chat, so people know it’s a bot. If someone asks, it always says so.">
              <label className="flex items-center gap-3 text-[15px] min-h-[36px]">
                <Switch checked={s.intro_enabled} disabled={saving} onCheckedChange={(intro_enabled) => save({ intro_enabled })} />
                {s.intro_enabled ? 'On' : 'Off'}
              </label>
              {s.intro_enabled && (
                <TextSetting label="Introduction" saved={s.intro_line} maxLength={200} saving={saving} onSave={(intro_line) => save({ intro_line })} />
              )}
            </Row>
          </Section>

          <Section title="When it replies">
            <Row title="Wait before replying" hint="Gives people time to finish a thought over a few messages.">
              <Choice label="Wait before replying" value={s.reply_wait_seconds} options={[3, 5, 8, 10]} format={(n) => plural(n, 'second')} onChange={(reply_wait_seconds) => save({ reply_wait_seconds })} />
            </Row>
            <Row title="After a teammate replies" hint="How long the bot stays out of that chat, counted from the last reply a person sent.">
              <Choice label="Pause after a teammate replies" value={s.human_pause_hours} options={[4, 12, 24, 72, 168]} format={hours} onChange={(human_pause_hours) => save({ human_pause_hours })} />
            </Row>
          </Section>

          <Section title="Alerts">
            <Row
              title="Who gets emails"
              hint={s.alert_emails.length
                ? 'They hear when chats need a person, or when the bot stops working.'
                : 'Every admin gets them now. Add an address to send them only there.'}
            >
              <AlertEmails emails={s.alert_emails} saving={saving} onSave={(alert_emails) => save({ alert_emails })} />
            </Row>
          </Section>

          <Section title="Limits and privacy">
            <Row title="Daily spending limit" hint="In US dollars, as Claude bills it. Once it’s reached, new DMs go to Needs you until midnight.">
              <Choice label="Daily spending limit" value={s.daily_budget_usd} options={[0.25, 0.5, 1, 2, 5]} format={(n) => `$${n.toFixed(2)}`} onChange={(daily_budget_usd) => save({ daily_budget_usd })} />
            </Row>
            <Row title="Replies to one person a day" hint="After this, the chat goes to Needs you.">
              <Choice label="Replies to one person a day" value={s.max_replies_per_person_per_day} options={[5, 10, 20, 50]} format={String} onChange={(max_replies_per_person_per_day) => save({ max_replies_per_person_per_day })} />
            </Row>
            <Row title="Keep chats for" hint="Then they’re deleted here, except ones still waiting for you. If you go past 7 days, the website’s privacy page needs changing too.">
              <Choice label="Keep chats for" value={s.retention_days} options={[1, 3, 7, 14, 30]} format={(n) => plural(n, 'day')} onChange={(retention_days) => save({ retention_days })} />
            </Row>
          </Section>

          <Section title="Advanced">
            <Row title="Answer quality" hint="Higher copes better with messy questions, and costs about 20 times as much per reply. Raise the daily limit if you switch.">
              <FilterPills
                ariaLabel="Answer quality"
                value={s.quality}
                onChange={(quality) => { if (quality !== s.quality) save({ quality }); }}
                options={[{ value: 'standard', label: 'Standard' }, { value: 'higher', label: 'Higher' }]}
              />
            </Row>
          </Section>
        </>
      )}

      <ConfirmDialog
        open={confirm === 'live'}
        title="Go live?"
        description="The bot will answer new DMs on its own. You can switch it off here at any time."
        confirmLabel="Go live"
        onConfirm={() => { setConfirm(null); setMode('live'); }}
        onCancel={() => setConfirm(null)}
      />
      <ConfirmDialog
        open={confirm === 'disconnect'}
        title="Disconnect Instagram?"
        description="The bot switches off and forgets the sign-in. Saved chats stay, but nobody can reply from here until you connect again."
        confirmLabel="Disconnect"
        cancelLabel="Keep connected"
        destructive
        onConfirm={disconnect}
        onCancel={() => setConfirm(null)}
      />
    </div>
  );
}
