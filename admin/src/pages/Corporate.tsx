import { useEffect, useMemo, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { Plus } from 'lucide-react';
import { fetchAdmin, ApiError, showApiError } from '@/lib/api';
import type { CorporateEvent, CorporateEventCompany } from '@/lib/types';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Textarea } from '@/components/ui/textarea';
import { Switch } from '@/components/ui/switch';
import { FormDrawer } from '@/components/FormDrawer';
import { PageHeader, StatusChip } from '@/components/fr';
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
  return new Date().toLocaleDateString('en-CA');
}

function formatMonthYear(dateStr: string): string {
  const d = new Date(`${dateStr}T00:00:00Z`);
  if (Number.isNaN(d.getTime())) return dateStr;
  return new Intl.DateTimeFormat('en-IN', { month: 'short', year: 'numeric', timeZone: 'UTC' }).format(d);
}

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

  // Deduplicated logo wall preview for published corporate events (matches boardgamecompany.in/corporate)
  const logoWall = useMemo(() => {
    const map = new Map<string, { company: CorporateEventCompany; event: CorporateEvent }>();
    for (const e of events) {
      if (!e.is_published) continue;
      for (const c of companiesOf(e)) {
        const key = c.name.trim().toLowerCase();
        if (!key) continue;
        const existing = map.get(key);
        if (!existing || (!existing.company.logo_url && c.logo_url)) {
          map.set(key, { company: c, event: e });
        }
      }
    }
    return [...map.values()];
  }, [events]);

  const missingLogoCount = logoWall.filter((x) => !x.company.logo_url).length;

  async function load() {
    setLoading(true);
    setError(null);
    try {
      const data = await fetchAdmin<{ corporate_events: CorporateEvent[] }>('/api/admin/corporate-events');
      setEvents(data.corporate_events || []);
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
  }

  function updateRow(key: number, patch: Partial<CorporateEventCompany>) {
    setCompanies((rows) => rows.map((r) => (r.key === key ? { ...r, ...patch } : r)));
  }

  function changeName(key: number, name: string) {
    setCompanies((rows) =>
      rows.map((r) => {
        if (r.key !== key) return r;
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
      setFormOpen(false);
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

  const editingEvent = editingId ? events.find((e) => e.id === editingId) ?? null : null;

  return (
    <div className="space-y-6">
      <PageHeader
        room="Events"
        back={{ to: '/events', label: 'Events' }}
        title="Corporate showcase"
        subtitle="What boardgamecompany.in/corporate shows: one logo tile per company, no dates."
        actions={
          <>
            <Button asChild variant="outline">
              <Link to="/events/corporate/enquiries">Enquiries</Link>
            </Button>
            <Button onClick={startCreate}>
              <Plus className="h-4 w-4" />
              Add a company event
            </Button>
          </>
        }
      />

      {error && <div className="fr-card p-4 text-[#991B1B]">{error}</div>}
      {loading && <div className="h-56 fr-card animate-pulse" />}

      {!loading && events.length === 0 && (
        <div className="fr-card p-8 text-center text-[#5E574C]">
          No corporate events yet. Add past events to build the company wall on the website.
        </div>
      )}

      {!loading && events.length > 0 && (
        <div className="grid gap-6 xl:grid-cols-[minmax(0,1fr)_360px] items-start">
          {/* Events table */}
          <div className="overflow-x-auto">
            <table className="fr-tbl text-[15px]">
              <thead>
                <tr>
                  <th className="w-[56%]">Event and companies</th>
                  <th className="w-[16%]">When</th>
                  <th className="w-[14%]">Shown</th>
                  <th className="w-[14%]" />
                </tr>
              </thead>
              <tbody>
                {events.map((e) => (
                  <tr key={e.id} className="hover:bg-[#FBF7F1]">
                    <td>
                      <div className="font-semibold text-[#1A1A1A]">{e.title || e.company_name}</div>
                      <div className="text-[13px] text-[#5E574C]">{e.company_name}</div>
                    </td>
                    <td className="text-[#5E574C] whitespace-nowrap">{formatMonthYear(e.event_date)}</td>
                    <td>
                      <button
                        type="button"
                        onClick={() => togglePublished(e)}
                        title="Click to show or hide on the website"
                        className="cursor-pointer"
                      >
                        <StatusChip tone={e.is_published ? 'teal' : 'draft'}>
                          {e.is_published ? 'Shown' : 'Hidden'}
                        </StatusChip>
                      </button>
                    </td>
                    <td className="text-right">
                      <Button type="button" variant="ghost" size="sm" onClick={() => startEdit(e)}>
                        Edit
                      </Button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>

          {/* Right column: Logo wall preview (FR-Corporate-desk) */}
          <section className="space-y-3">
            <h2 className="sg text-[22px] font-bold">Logo wall preview</h2>
            <div className="grid grid-cols-3 gap-2.5">
              {logoWall.map(({ company, event }) =>
                company.logo_url ? (
                  <button
                    key={company.name}
                    type="button"
                    onClick={() => startEdit(event)}
                    title={`${company.name} — tap to edit`}
                    className="h-[74px] rounded-[12px] border border-[#E8DECF] bg-white p-2.5 flex items-center justify-center hover:border-[#CDBFA9] cursor-pointer"
                  >
                    <img
                      src={company.logo_url}
                      alt={company.name}
                      className="max-h-full max-w-full object-contain"
                    />
                  </button>
                ) : (
                  <button
                    key={company.name}
                    type="button"
                    onClick={() => startEdit(event)}
                    className="h-[74px] rounded-[12px] border border-dashed border-[#CDBFA9] bg-[#FBF7F1] p-2 flex flex-col items-center justify-center text-center gap-0.5 hover:border-[#1A1A1A] cursor-pointer"
                  >
                    <span className="text-[13px] font-bold text-[#1A1A1A] leading-tight line-clamp-1">
                      {company.name}
                    </span>
                    <span className="text-[12px] text-[#5E574C]">Add logo</span>
                  </button>
                ),
              )}
            </div>
            <p className="text-[14px] text-[#5E574C]">
              Each company shows once, however many events.
              {missingLogoCount > 0 && (
                <>
                  {' '}
                  {missingLogoCount} still {missingLogoCount === 1 ? 'needs' : 'need'} a logo: tap a dashed tile to add one.
                </>
              )}
            </p>
          </section>
        </div>
      )}

      {/* Drawer editor */}
      <FormDrawer
        open={formOpen}
        title={editingId ? 'Edit company event' : 'Add a company event'}
        subtitle="Shown on boardgamecompany.in/corporate"
        dirty={false}
        saving={saving}
        onCancel={() => { setFormOpen(false); resetForm(); }}
        onSave={save}
        saveLabel={editingId ? 'Save changes' : 'Add event'}
        extraFooter={
          editingEvent ? (
            <Button type="button" variant="destructive" size="sm" onClick={() => remove(editingEvent)}>
              Delete
            </Button>
          ) : undefined
        }
      >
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

        <div className="space-y-2.5">
          <Label className="text-[15px] font-semibold">Companies involved</Label>
          <p className="text-[13px] text-[#5E574C]">
            Add every company that took part. Each gets its own tile on the logo wall.
          </p>
          <datalist id="known-companies">
            {[...knownCompanies.values()].map((c) => (
              <option key={c.name} value={c.name} />
            ))}
          </datalist>
          {companies.map((c, i) => (
            <div key={c.key} className="fr-card p-3 space-y-2.5">
              <div className="flex items-center gap-2">
                <Input
                  value={c.name}
                  onChange={(e) => changeName(c.key, e.target.value)}
                  list="known-companies"
                  placeholder={i === 0 ? 'e.g. Basecamp' : 'e.g. Another company'}
                  aria-label={`Company ${i + 1} name`}
                  className="bg-white border-[#CDBFA9] min-h-[44px]"
                />
                {companies.length > 1 && (
                  <div className="flex shrink-0">
                    <Button type="button" variant="ghost" size="icon-sm" disabled={i === 0} onClick={() => moveRow(c.key, -1)} aria-label="Move up">↑</Button>
                    <Button type="button" variant="ghost" size="icon-sm" disabled={i === companies.length - 1} onClick={() => moveRow(c.key, 1)} aria-label="Move down">↓</Button>
                  </div>
                )}
              </div>
              <div className="flex flex-wrap items-center gap-2">
                {c.logo_url ? (
                  <img src={c.logo_url} alt={`${c.name || 'Company'} logo`} className="h-10 w-20 object-contain rounded border border-[#E8DECF] bg-white p-1" />
                ) : (
                  <span className="text-[13px] text-[#5E574C]">No logo yet</span>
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
                  <Button type="button" variant="ghost" size="sm" className="ml-auto text-[#991B1B]" onClick={() => removeRow(c.key)}>
                    Remove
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
            <p className="text-[14px] text-[#5E574C]">
              Shown as <strong className="text-[#1A1A1A]">{displayName}</strong>
            </p>
          )}
          {duplicate && <p className="text-[14px] text-[#991B1B]">{duplicate} is listed twice — remove one.</p>}
          {joined && (
            <p className="text-[14px] text-[#991B1B]">
              Put each company in its own row instead of joining them with “×”.
            </p>
          )}
        </div>

        <div className="space-y-1.5">
          <Label className="text-[15px] font-semibold">Event name (optional)</Label>
          <Input
            value={title}
            onChange={(e) => setTitle(e.target.value)}
            placeholder="e.g. Founders’ Game Night"
            className="bg-white border-[#CDBFA9] min-h-[44px]"
          />
        </div>

        <div className="grid grid-cols-2 gap-3">
          <div className="min-w-0 space-y-1.5">
            <Label className="text-[15px] font-semibold">Event date</Label>
            <Input
              type="date"
              value={eventDate}
              onChange={(e) => setEventDate(e.target.value)}
              className="bg-white border-[#CDBFA9] h-11 text-sm"
            />
          </div>
          <div className="min-w-0 space-y-1.5">
            <Label className="text-[15px] font-semibold">People (optional)</Label>
            <Input
              type="number"
              value={headcount}
              onChange={(e) => setHeadcount(e.target.value)}
              inputMode="numeric"
              min="1"
              placeholder="e.g. 40"
              className="bg-white border-[#CDBFA9] h-11"
            />
          </div>
        </div>

        <div className="space-y-1.5">
          <Label className="text-[15px] font-semibold">Short description (optional)</Label>
          <Textarea
            value={description}
            onChange={(e) => setDescription(e.target.value)}
            placeholder="Shown on the corporate showcase page."
            maxLength={500}
            className="bg-white border-[#CDBFA9]"
          />
        </div>

        <div className="space-y-1.5">
          <Label className="text-[15px] font-semibold">Client quote (optional)</Label>
          <Textarea
            value={testimonial}
            onChange={(e) => setTestimonial(e.target.value)}
            placeholder="e.g. Best team event we’ve done all year!"
            maxLength={500}
            className="bg-white border-[#CDBFA9]"
          />
        </div>

        <div className="fr-card p-3.5 flex items-center justify-between gap-3">
          <div>
            <Label htmlFor="corp-published" className="text-[15px] font-semibold">Show on website</Label>
            <p className="text-[13px] text-[#5E574C]">Include its logos on boardgamecompany.in/corporate</p>
          </div>
          <Switch id="corp-published" checked={published} onCheckedChange={setPublished} />
        </div>
      </FormDrawer>
    </div>
  );
}
