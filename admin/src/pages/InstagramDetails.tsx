import { useCallback, useEffect, useState } from 'react';
import { toast } from 'sonner';
import { InstagramHeader, TypedPriceWarning } from '@/components/InstagramNav';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Textarea } from '@/components/ui/textarea';
import { ApiError, fetchAdmin } from '@/lib/api';
import { hasTypedPrice, type CommunityDetails } from '@/lib/instagram';
import { useRevalidate } from '@/lib/revalidate';

const API = '/api/admin/instagram/details';
type Key = Exclude<keyof CommunityDetails, 'version'>;

const FIELDS: Array<{ key: Key; label: string; hint?: string; type: 'url' | 'tel' | 'text'; max: number }> = [
  { key: 'whatsapp_group_url', label: 'WhatsApp group link', type: 'url', max: 300, hint: 'If you reset the group’s invite link, paste the new one here.' },
  { key: 'contact_whatsapp', label: 'WhatsApp number people can message', type: 'tel', max: 25, hint: 'With its country code.' },
  { key: 'instagram_url', label: 'Instagram', type: 'text', max: 300, hint: 'A link or an @name.' },
  { key: 'discord_url', label: 'Discord invite (optional)', type: 'url', max: 300 },
  { key: 'player_count_label', label: 'How many players', type: 'text', max: 20, hint: 'As you’d say it, like “4k+”.' },
];

const phone = (digits: string) => digits.replace(/^91(\d{5})(\d{5})$/, '+91 $1 $2').replace(/^(\d)/, '+$1');
const shown = (d: CommunityDetails, key: Key) => (key === 'contact_whatsapp' ? phone(d[key]) : d[key] ?? '');

export default function InstagramDetails() {
  const [details, setDetails] = useState<CommunityDetails | null>(null);
  const [typed, setTyped] = useState<Partial<Record<Key, string>>>({});
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);

  const load = useCallback(async () => {
    try {
      setDetails((await fetchAdmin<{ details: CommunityDetails }>(API)).details);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Couldn’t load the details. Check your connection and try again.');
    }
  }, []);
  useEffect(() => { load(); }, [load]);
  useRevalidate(load);

  const value = (key: Key) => typed[key] ?? (details ? shown(details, key) : '');
  const changes = details
    ? Object.fromEntries((Object.keys(typed) as Key[]).filter((k) => typed[k] !== shown(details, k)).map((k) => [k, typed[k]]))
    : {};
  const dirty = Object.keys(changes).length > 0;
  const set = (key: Key, text: string) => { setTyped((t) => ({ ...t, [key]: text })); setError(null); };

  async function save() {
    setSaving(true);
    try {
      const saved = await fetchAdmin<{ details: CommunityDetails }>(API, {
        method: 'PATCH', body: JSON.stringify({ ...changes, version: details!.version }),
      });
      setDetails(saved.details); setTyped({}); setError(null);
      toast.success('Saved. It can take a minute to reach everywhere.');
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'That didn’t save. Try again.');
      if (err instanceof ApiError && err.status === 409) load();
    } finally {
      setSaving(false);
    }
  }

  return (
    <div className="space-y-5 max-w-[760px]">
      <InstagramHeader
        title="BGC details"
        subtitle="Used by the Instagram bot, and by AI assistants like Claude and ChatGPT when people ask them about BGC. The website’s own pages keep their own copies."
      />
      {!details && !error && <div className="h-72 fr-card animate-pulse" />}
      {error && <div role="alert" className="fr-card p-4 text-[#991B1B]">{error}</div>}
      {details && (
        <form className="fr-card p-4 space-y-5" onSubmit={(e) => { e.preventDefault(); save(); }}>
          {FIELDS.map((f) => (
            <div key={f.key} className="space-y-1.5">
              <Label htmlFor={`detail-${f.key}`}>{f.label}</Label>
              <Input
                id={`detail-${f.key}`} type={f.type === 'url' ? 'text' : f.type} inputMode={f.type} maxLength={f.max}
                value={value(f.key)} onChange={(e) => set(f.key, e.target.value)} className="h-11 bg-white"
              />
              {f.hint && <p className="text-[13px] text-[#5E574C]">{f.hint}</p>}
            </div>
          ))}
          <div className="space-y-1.5">
            <Label htmlFor="detail-about">About BGC</Label>
            <Textarea id="detail-about" rows={3} maxLength={600} value={value('about')} onChange={(e) => set('about', e.target.value)} />
            {hasTypedPrice(value('about')) && <TypedPriceWarning />}
          </div>
          <div className="flex gap-2">
            <Button type="submit" disabled={!dirty || saving}>{saving ? 'Saving…' : 'Save'}</Button>
            {dirty && <Button type="button" variant="outline" onClick={() => { setTyped({}); setError(null); }}>Undo changes</Button>}
          </div>
        </form>
      )}
    </div>
  );
}
