import { useEffect, useMemo, useRef, useState } from 'react';
import { fetchAdmin, ApiError, showApiError } from '@/lib/api';
import type { CorporateEvent, CorporateEventCompany } from '@/lib/types';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Textarea } from '@/components/ui/textarea';
import { Switch } from '@/components/ui/switch';
import { Badge } from '@/components/ui/badge';
import { toast } from 'sonner';

const LOGO_TYPES = ['image/png', 'image/jpeg', 'image/webp', 'image/svg+xml'];
const MAX_COMPANIES = 8;

interface CompanyRow extends CorporateEventCompany {
  key: number;
}

let nextKey = 1;
function blankRow(): CompanyRow {
  return { key: nextKey++, name: '', logo_url: null };
}

function today(): string {
  return new Date().toLocaleDateString('en-CA'); // YYYY-MM-DD in local time
}

function isUpcoming(e: CorporateEvent): boolean {
  return e.event_date >= today();
}

// Rows saved before multi-company support have an empty list; fall back to
// the single legacy company so editing still works.
function companiesOf(e: CorporateEvent): CorporateEventCompany[] {
  if (e.companies && e.companies.length > 0) return e.companies;
  return [{ name: e.company_name, logo_url: e.logo_url }];
}

export default function Corporate() {
  const [events, setEvents] = useState<CorporateEvent[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const [formOpen, setFormOpen] = useState(false);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [companies, setCompanies] = useState<CompanyRow[]>([blankRow()]);
  const [title, setTitle] = useState('');
  const [eventDate, setEventDate] = useState(today());
  const [headcount, setHeadcount] = useState('');
  const [description, setDescription] = useState('');
  const [testimonial, setTestimonial] = useState('');
  const [published, setPublished] = useState(true);
  const [uploadingKey, setUploadingKey] = useState<number | null>(null);
  const [saving, setSaving] = useState(false);
  const fileRef = useRef<HTMLInputElement>(null);
  const uploadTarget = useRef<number | null>(null);

  // Every company seen on any event, newest first, so typing a known name
  // can reuse its logo instead of uploading it again.
  const knownCompanies = useMemo(() => {
    const map = new Map<string, CorporateEventCompany>();
    for (const e of events) {
      for (const c of companiesOf(e)) {
        const key = c.name.trim().toLowerCase();
        const existing = map.get(key);
        if (!existing || (!existing.logo_url && c.logo_url)) map.set(key, c);
      }
    }
    return map;
  }, [events]);

  async function load() {
    setLoading(true);
    setError(null);
    try {
      const data = await fetchAdmin<{ corporate_events: CorporateEvent[] }>('/api/admin/corporate-events');
      setEvents(data.corporate_events);
    } catch (e) {
      setError(e instanceof ApiError ? e.message : 'Failed to load');
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => { load(); }, []);

  function resetForm() {
    setEditingId(null);
    setCompanies([blankRow()]);
    setTitle('');
    setEventDate(today());
    setHeadcount('');
    setDescription('');
    setTestimonial('');
    setPublished(true);
    if (fileRef.current) fileRef.current.value = '';
  }

  function startCreate() {
    resetForm();
    setFormOpen(true);
  }

  function startEdit(e: CorporateEvent) {
    setEditingId(e.id);
    setCompanies(companiesOf(e).map((c) => ({ key: nextKey++, name: c.name, logo_url: c.logo_url })));
    setTitle(e.title || '');
    setEventDate(e.event_date);
    setHeadcount(e.headcount ? String(e.headcount) : '');
    setDescription(e.description || '');
    setTestimonial(e.testimonial || '');
    setPublished(e.is_published);
    if (fileRef.current) fileRef.current.value = '';
    setFormOpen(true);
    window.scrollTo({ top: 0, behavior: 'smooth' });
  }

  function updateRow(key: number, patch: Partial<CorporateEventCompany>) {
    setCompanies((rows) => rows.map((r) => (r.key === key ? { ...r, ...patch } : r)));
  }

  function changeName(key: number, name: string) {
    setCompanies((rows) =>
      rows.map((r) => {
        if (r.key !== key) return r;
        // Reuse the logo from an earlier event with the same company, unless
        // this row already has one.
        const known = knownCompanies.get(name.trim().toLowerCase());
        if (!r.logo_url && known?.logo_url) return { ...r, name, logo_url: known.logo_url };
        return { ...r, name };
      }),
    );
  }

  function addRow() {
    setCompanies((rows) => (rows.length >= MAX_COMPANIES ? rows : [...rows, blankRow()]));
  }

  function removeRow(key: number) {
    setCompanies((rows) => (rows.length <= 1 ? rows : rows.filter((r) => r.key !== key)));
  }

  function moveRow(key: number, delta: -1 | 1) {
    setCompanies((rows) => {
      const i = rows.findIndex((r) => r.key === key);
      const j = i + delta;
      if (i < 0 || j < 0 || j >= rows.length) return rows;
      const next = [...rows];
      [next[i], next[j]] = [next[j], next[i]];
      return next;
    });
  }

  function pickLogo(key: number) {
    uploadTarget.current = key;
    if (fileRef.current) {
      fileRef.current.value = '';
      fileRef.current.click();
    }
  }

  async function uploadLogo(file: File) {
    const key = uploadTarget.current;
    if (key === null) return;
    if (!LOGO_TYPES.includes(file.type)) {
      toast.error('Logo must be a PNG, JPG, WebP or SVG image');
      return;
    }
    if (file.size > 2 * 1024 * 1024) {
      toast.error('Logo must be under 2 MB');
      return;
    }
    setUploadingKey(key);
    try {
      const buf = await file.arrayBuffer();
      let binary = '';
      const bytes = new Uint8Array(buf);
      for (let i = 0; i < bytes.length; i++) binary += String.fromCharCode(bytes[i]);
      const data = await fetchAdmin<{ url: string }>('/api/admin/corporate-events/logo', {
        method: 'POST',
        body: JSON.stringify({ content_type: file.type, data_base64: btoa(binary) }),
      });
      updateRow(key, { logo_url: data.url });
      toast.success('Logo uploaded');
    } catch (e) {
      showApiError(e);
    } finally {
      setUploadingKey(null);
    }
  }

  const names = companies.map((c) => c.name.trim());
  const displayName = names.filter(Boolean).join(' × ');
  const duplicate = names.find((n, i) => n && names.findIndex((m) => m.toLowerCase() === n.toLowerCase()) !== i);
  const missingName = names.some((n) => !n);
  const joined = names.find((n) => n.includes('×'));
  const canSave = !missingName && !duplicate && !joined && /^\d{4}-\d{2}-\d{2}$/.test(eventDate);

  async function save() {
    if (missingName) {
      toast.error('Every company needs a name — fill it in or remove the empty row');
      return;
    }
    if (joined) {
      toast.error('Put each company in its own row instead of joining them with "×"');
      return;
    }
    if (duplicate) {
      toast.error(`${duplicate} is listed twice — remove one of them`);
      return;
    }
    if (!canSave) {
      toast.error('Pick the event date');
      return;
    }
    const count = headcount.trim() ? parseInt(headcount, 10) : null;
    if (count !== null && (!Number.isInteger(count) || count < 1)) {
      toast.error('People count must be a whole number of 1 or more');
      return;
    }
    setSaving(true);
    const payload = {
      companies: companies.map((c) => ({ name: c.name.trim(), logo_url: c.logo_url })),
      title: title.trim() || null,
      event_date: eventDate,
      headcount: count,
      description: description.trim() || null,
      testimonial: testimonial.trim() || null,
      is_published: published,
    };
    try {
      if (editingId) {
        await fetchAdmin(`/api/admin/corporate-events/${editingId}`, {
          method: 'PATCH',
          body: JSON.stringify(payload),
        });
        toast.success(`${displayName} updated`);
      } else {
        await fetchAdmin('/api/admin/corporate-events', {
          method: 'POST',
          body: JSON.stringify(payload),
        });
        toast.success(`${displayName} added`);
      }
      resetForm();
      setFormOpen(false);
      load();
    } catch (e) {
      showApiError(e);
    } finally {
      setSaving(false);
    }
  }

  async function remove(e: CorporateEvent) {
    if (!confirm(`Delete the ${e.company_name} event? It will disappear from the website.`)) return;
    try {
      await fetchAdmin(`/api/admin/corporate-events/${e.id}`, { method: 'DELETE' });
      toast.success('Corporate event deleted');
      load();
    } catch (err) {
      showApiError(err);
    }
  }

  async function togglePublished(e: CorporateEvent) {
    try {
      await fetchAdmin(`/api/admin/corporate-events/${e.id}`, {
        method: 'PATCH',
        body: JSON.stringify({ is_published: !e.is_published }),
      });
      toast.success(e.is_published ? 'Hidden from website' : 'Now showing on website');
      load();
    } catch (err) {
      showApiError(err);
    }
  }

  return (
    <div className="p-4 space-y-4">
      <div className="flex flex-wrap items-end gap-3">
        <h1 className="text-2xl font-heading font-semibold">Corporate</h1>
        <p className="text-sm text-muted-foreground">Company events shown on the public Corporate page.</p>
        <Button className="ml-auto" onClick={() => (formOpen ? setFormOpen(false) : startCreate())}>
          {formOpen ? 'Close' : 'Add corporate event'}
        </Button>
      </div>

      {formOpen && (
        <div className="rounded border p-4 space-y-3 bg-muted/30">
          <input
            ref={fileRef}
            type="file"
            accept={LOGO_TYPES.join(',')}
            className="hidden"
            onChange={(e) => {
              const f = e.target.files?.[0];
              if (f) uploadLogo(f);
            }}
          />

          <div className="space-y-2">
            <Label>Companies involved</Label>
            <p className="text-xs text-muted-foreground">
              Add every company that was part of this event. Each one gets its own logo on the website.
            </p>
            <datalist id="known-companies">
              {[...knownCompanies.values()].map((c) => (
                <option key={c.name} value={c.name} />
              ))}
            </datalist>
            {companies.map((c, i) => (
              <div key={c.key} className="rounded border bg-background p-3 space-y-2">
                <div className="flex items-center gap-2">
                  <Input
                    value={c.name}
                    onChange={(e) => changeName(c.key, e.target.value)}
                    list="known-companies"
                    placeholder={i === 0 ? 'e.g. Acme India' : 'e.g. Another company'}
                    aria-label={`Company ${i + 1} name`}
                  />
                  {companies.length > 1 && (
                    <div className="flex shrink-0">
                      <Button type="button" variant="ghost" size="sm" disabled={i === 0} onClick={() => moveRow(c.key, -1)} aria-label="Move up">↑</Button>
                      <Button type="button" variant="ghost" size="sm" disabled={i === companies.length - 1} onClick={() => moveRow(c.key, 1)} aria-label="Move down">↓</Button>
                    </div>
                  )}
                </div>
                <div className="flex flex-wrap items-center gap-2">
                  {c.logo_url ? (
                    <img src={c.logo_url} alt={`${c.name || 'Company'} logo`} className="h-10 w-20 object-contain rounded border bg-white p-1" />
                  ) : (
                    <span className="text-xs text-muted-foreground">No logo — the website shows the name instead</span>
                  )}
                  <Button type="button" variant="outline" size="sm" disabled={uploadingKey !== null} onClick={() => pickLogo(c.key)}>
                    {uploadingKey === c.key ? 'Uploading…' : c.logo_url ? 'Replace logo' : 'Upload logo'}
                  </Button>
                  {c.logo_url && (
                    <Button type="button" variant="ghost" size="sm" onClick={() => updateRow(c.key, { logo_url: null })}>
                      Remove logo
                    </Button>
                  )}
                  {companies.length > 1 && (
                    <Button type="button" variant="ghost" size="sm" className="ml-auto text-destructive" onClick={() => removeRow(c.key)}>
                      Remove company
                    </Button>
                  )}
                </div>
              </div>
            ))}
            {companies.length < MAX_COMPANIES && (
              <Button type="button" variant="outline" size="sm" onClick={addRow}>
                + Add another company
              </Button>
            )}
            {displayName && (
              <p className="text-sm">
                Shown on the website as <span className="font-semibold">{displayName}</span>
              </p>
            )}
            {duplicate && <p className="text-sm text-destructive">{duplicate} is listed twice — remove one of them.</p>}
            {joined && (
              <p className="text-sm text-destructive">
                “{joined}” looks like several companies — put each one in its own row with “+ Add another company”.
              </p>
            )}
          </div>

          <div>
            <Label>Event name (optional)</Label>
            <Input
              value={title}
              onChange={(e) => setTitle(e.target.value)}
              placeholder="e.g. Game Night Offsite"
            />
          </div>

          <div className="grid grid-cols-2 gap-3">
            <div>
              <Label>Event date</Label>
              <Input type="date" value={eventDate} onChange={(e) => setEventDate(e.target.value)} />
            </div>
            <div>
              <Label>People (optional)</Label>
              <Input
                type="number"
                value={headcount}
                onChange={(e) => setHeadcount(e.target.value)}
                inputMode="numeric"
                min="1"
                placeholder="e.g. 40"
              />
            </div>
          </div>

          <div>
            <Label>Short description (optional, shown on the website)</Label>
            <Textarea
              value={description}
              onChange={(e) => setDescription(e.target.value)}
              placeholder="e.g. An evening of social deduction and strategy games for the Bangalore team."
              maxLength={500}
            />
          </div>

          <div>
            <Label>Client quote (optional, shown on the website)</Label>
            <Textarea
              value={testimonial}
              onChange={(e) => setTestimonial(e.target.value)}
              placeholder="e.g. Best team event we've done all year!"
              maxLength={500}
            />
          </div>

          <div className="flex items-center gap-2">
            <Switch id="published" checked={published} onCheckedChange={setPublished} />
            <Label htmlFor="published">Show on website</Label>
          </div>

          <Button onClick={save} disabled={saving || uploadingKey !== null || !canSave}>
            {saving ? 'Saving…' : editingId ? 'Save changes' : 'Add event'}
          </Button>
        </div>
      )}

      {loading && <div className="text-sm text-muted-foreground">Loading…</div>}
      {error && <div className="text-sm text-destructive">{error}</div>}

      {!loading && events.length === 0 && (
        <div className="text-sm text-muted-foreground">
          No corporate events yet. Add past events to build the company wall on the website.
        </div>
      )}

      {!loading && events.length > 0 && (
        <div className="overflow-x-auto rounded border">
          <table className="w-full text-sm">
            <thead className="bg-muted">
              <tr className="text-left">
                <th className="p-2">Logos</th>
                <th className="p-2">Companies</th>
                <th className="p-2">Event</th>
                <th className="p-2">Date</th>
                <th className="p-2">People</th>
                <th className="p-2">Website</th>
                <th className="p-2 text-right">Actions</th>
              </tr>
            </thead>
            <tbody>
              {events.map((e) => {
                const logos = companiesOf(e).filter((c) => c.logo_url);
                return (
                  <tr key={e.id} className="border-t">
                    <td className="p-2">
                      {logos.length > 0 ? (
                        <div className="flex gap-1">
                          {logos.map((c) => (
                            <img key={c.name} src={c.logo_url!} alt={c.name} title={c.name} className="h-8 w-8 object-contain rounded bg-white border p-0.5" />
                          ))}
                        </div>
                      ) : (
                        <span className="text-muted-foreground">—</span>
                      )}
                    </td>
                    <td className="p-2 font-medium whitespace-nowrap">{e.company_name}</td>
                    <td className="p-2 max-w-xs truncate" title={e.title || ''}>{e.title || '—'}</td>
                    <td className="p-2 whitespace-nowrap">
                      {e.event_date}
                      {isUpcoming(e) && <Badge className="ml-2" variant="secondary">upcoming</Badge>}
                    </td>
                    <td className="p-2">{e.headcount ?? '—'}</td>
                    <td className="p-2">
                      <button
                        type="button"
                        onClick={() => togglePublished(e)}
                        title="Tap to toggle"
                        className="cursor-pointer"
                      >
                        <Badge variant={e.is_published ? 'default' : 'outline'}>
                          {e.is_published ? 'shown' : 'hidden'}
                        </Badge>
                      </button>
                    </td>
                    <td className="p-2 text-right whitespace-nowrap">
                      <Button variant="ghost" size="sm" onClick={() => startEdit(e)}>Edit</Button>
                      <Button variant="ghost" size="sm" onClick={() => remove(e)}>Delete</Button>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}
