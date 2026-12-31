import { useState, type ReactNode } from 'react';
import { toast } from 'sonner';
import { FormDrawer } from '@/components/FormDrawer';
import { NumberInput } from '@/components/NumberInput';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { Textarea } from '@/components/ui/textarea';
import { ApiError, fetchAdmin } from '@/lib/api';
import {
  BUDGET_LABELS, CHANNEL_LABELS, COMPANY_TYPE_LABELS, formatPreferredMonth, sameCompany, stageOf, VENUE_FOR_US,
  type CompanyType, type CorporateLead, type LeadBudget, type LeadChannel, type LeadDirection, type LeadVenue,
} from '@/lib/corporateLead';
import { todayIstYmd } from '@/lib/guildPlan';
import { Choices } from './Choices';

const NONE = 'none';

interface Form {
  direction: LeadDirection;
  channel: LeadChannel;
  source: string;
  company: string;
  company_type: CompanyType | typeof NONE;
  website: string;
  contact_name: string;
  contact_role: string;
  email: string;
  phone: string;
  team_size: number | null;
  preferred_month: string;
  venue: LeadVenue;
  budget_band: LeadBudget;
  message: string;
  why_now: string;
  mention: string;
  research_url: string;
  amount_inr: number | null;
  event_date: string;
}

const CHANNELS: Record<LeadDirection, LeadChannel[]> = {
  inbound: ['whatsapp', 'email', 'phone', 'instagram', 'referral', 'in_person', 'website', 'other'],
  outbound: ['email', 'linkedin', 'whatsapp', 'phone', 'instagram', 'referral', 'in_person', 'other'],
};

function startingForm(lead: CorporateLead | null): Form {
  return {
    direction: lead?.direction ?? 'inbound',
    channel: lead?.channel ?? 'whatsapp',
    source: lead?.source ?? '',
    company: lead?.company ?? '',
    company_type: lead?.company_type ?? NONE,
    website: lead?.website ?? '',
    contact_name: lead?.contact_name ?? '',
    contact_role: lead?.contact_role ?? '',
    email: lead?.email ?? '',
    phone: lead?.phone ?? '',
    team_size: lead?.team_size ?? null,
    preferred_month: lead?.preferred_month ?? NONE,
    venue: lead?.venue ?? 'not_sure',
    budget_band: lead?.budget_band ?? 'not_sure',
    message: lead?.message ?? '',
    why_now: lead?.why_now ?? '',
    mention: lead?.mention ?? '',
    research_url: lead?.research_url ?? '',
    amount_inr: lead?.amount_inr ?? null,
    event_date: lead?.event_date ?? '',
  };
}

/** This month to two years ahead, plus the one already picked if it has passed. */
function monthOptions(current: string): string[] {
  const [y, m] = todayIstYmd().split('-').map(Number);
  const list = Array.from({ length: 25 }, (_, i) => {
    const idx = y * 12 + (m - 1) + i;
    return `${Math.floor(idx / 12)}-${String((idx % 12) + 1).padStart(2, '0')}-01`;
  });
  return current === NONE || list.includes(current) ? list : [current, ...list];
}

function Field({ id, label, hint, children }: { id: string; label: string; hint?: string; children: ReactNode }) {
  return (
    <div className="space-y-1.5">
      <Label htmlFor={id}>{label}</Label>
      {children}
      {hint && <p className="text-[13px] text-[#5E574C]">{hint}</p>}
    </div>
  );
}

function Pick<T extends string>({ id, value, onChange, options }: { id: string; value: T; onChange: (v: T) => void; options: Array<{ value: T; label: string }> }) {
  return (
    <Select value={value} onValueChange={(v) => onChange(v as T)}>
      <SelectTrigger id={id} className="bg-white min-h-[44px] w-full"><SelectValue /></SelectTrigger>
      <SelectContent>{options.map((o) => <SelectItem key={o.value} value={o.value}>{o.label}</SelectItem>)}</SelectContent>
    </Select>
  );
}

const asOptions = <T extends string>(labels: Record<T, string>) => (Object.keys(labels) as T[]).map((value) => ({ value, label: labels[value] }));

interface Props {
  /** The lead being edited; null to add one. */
  lead: CorporateLead | null;
  leads: CorporateLead[];
  onClose: () => void;
  onSaved: (lead: CorporateLead) => void;
  onOpen: (id: string) => void;
}

/** Mount it with a `key` per opening. */
export function LeadFormDrawer({ lead, leads, onClose, onSaved, onOpen }: Props) {
  const [start] = useState(() => startingForm(lead));
  const [id] = useState(() => lead?.id ?? crypto.randomUUID());
  const [form, setForm] = useState(start);
  const [more, setMore] = useState(lead !== null);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const set = <K extends keyof Form>(key: K, value: Form[K]) => setForm((f) => ({ ...f, [key]: value }));
  const dirty = JSON.stringify(form) !== JSON.stringify(start);
  const matches = sameCompany(leads, form.company, lead?.id);
  const channels = CHANNELS[form.direction].includes(form.channel) ? CHANNELS[form.direction] : [form.channel, ...CHANNELS[form.direction]];

  function setDirection(direction: LeadDirection) {
    // Keep the way in if they already chose one that fits.
    setForm((f) => ({ ...f, direction, channel: lead || f.channel !== CHANNELS[f.direction][0] ? f.channel : CHANNELS[direction][0] }));
  }

  async function save() {
    if (!form.company.trim()) return setError('Enter the company name.');
    setSaving(true);
    setError(null);
    const body = {
      ...form,
      company_type: form.company_type === NONE ? null : form.company_type,
      preferred_month: form.preferred_month === NONE ? null : form.preferred_month,
      event_date: form.event_date || null,
    };
    try {
      const { lead: saved } = await fetchAdmin<{ lead: CorporateLead }>(
        lead ? `/api/admin/corporate-leads/${lead.id}` : '/api/admin/corporate-leads',
        { method: lead ? 'PATCH' : 'POST', body: JSON.stringify(lead ? body : { id, ...body }) },
      );
      toast.success(lead ? 'Saved' : `${saved.company} added`);
      onSaved(saved);
    } catch (e) {
      setError(e instanceof ApiError ? e.message : 'That didn’t save. Try again.');
    } finally {
      setSaving(false);
    }
  }

  return (
    <FormDrawer
      open
      title={lead ? `Edit ${lead.company}` : 'Add a lead'}
      subtitle={lead ? undefined : 'Only the company name is needed. Add the rest when you know it.'}
      dirty={dirty}
      saving={saving}
      errorMessage={error}
      saveLabel={lead ? 'Save' : 'Add lead'}
      onCancel={onClose}
      onSave={() => void save()}
    >
      <Choices
        label="Who started it?"
        options={[{ value: 'inbound', label: 'They contacted us' }, { value: 'outbound', label: 'We’re contacting them' }]}
        value={form.direction}
        onChange={setDirection}
      />

      <Field id="lead-company" label="Company">
        <Input id="lead-company" value={form.company} maxLength={120} autoComplete="off" onChange={(e) => set('company', e.target.value)} />
        {matches.length > 0 && (
          <div role="status" className="rounded-[10px] bg-[#FEF3C7] text-[#78350F] px-3 py-2 text-[14px] flex flex-wrap items-center justify-between gap-2">
            <span>{matches[0].company} is already a lead ({stageOf(matches[0]).label.toLowerCase()}).</span>
            {!lead && <Button type="button" size="sm" variant="outline" onClick={() => onOpen(matches[0].id)}>Open it</Button>}
          </div>
        )}
      </Field>

      <Field id="lead-channel" label={form.direction === 'inbound' ? 'How did they reach us?' : 'How will we reach them?'}>
        <Pick id="lead-channel" value={form.channel} onChange={(v) => set('channel', v)} options={channels.map((value) => ({ value, label: CHANNEL_LABELS[value] }))} />
      </Field>

      <Field id="lead-contact" label="Contact’s name">
        <Input id="lead-contact" value={form.contact_name} maxLength={200} autoComplete="off" onChange={(e) => set('contact_name', e.target.value)} />
      </Field>
      <div className="grid gap-4 sm:grid-cols-2">
        <Field id="lead-phone" label="Phone">
          <Input id="lead-phone" type="tel" inputMode="tel" value={form.phone} autoComplete="off" onChange={(e) => set('phone', e.target.value)} />
        </Field>
        <Field id="lead-email" label="Email">
          <Input id="lead-email" type="email" inputMode="email" value={form.email} autoComplete="off" onChange={(e) => set('email', e.target.value)} />
        </Field>
      </div>

      <Field id="lead-message" label="What do they want?">
        <Textarea id="lead-message" rows={3} maxLength={2000} value={form.message} onChange={(e) => set('message', e.target.value)} placeholder="e.g. Game night for the whole team after their offsite" />
      </Field>

      {!more && <Button type="button" variant="outline" onClick={() => setMore(true)}>Add more details</Button>}

      {more && (
        <>
          <div className="grid gap-4 sm:grid-cols-2">
            <Field id="lead-people" label="People">
              <NumberInput id="lead-people" value={form.team_size} onChange={(v) => set('team_size', v)} placeholder="e.g. 40" />
            </Field>
            <Field id="lead-month" label="Month">
              <Pick id="lead-month" value={form.preferred_month} onChange={(v) => set('preferred_month', v)}
                options={[{ value: NONE, label: 'Not sure yet' }, ...monthOptions(form.preferred_month).map((m) => ({ value: m, label: formatPreferredMonth(m) }))]} />
            </Field>
            <Field id="lead-venue" label="Where">
              <Pick id="lead-venue" value={form.venue} onChange={(v) => set('venue', v)} options={asOptions(VENUE_FOR_US)} />
            </Field>
            <Field id="lead-budget" label="Budget">
              <Pick id="lead-budget" value={form.budget_band} onChange={(v) => set('budget_band', v)} options={asOptions(BUDGET_LABELS)} />
            </Field>
            {lead && (
              <>
                <Field id="lead-amount" label={lead.status === 'won' ? 'Booked for (₹)' : 'Proposed amount (₹)'}>
                  <NumberInput id="lead-amount" allowRupees value={form.amount_inr} onChange={(v) => set('amount_inr', v)} />
                </Field>
                <Field id="lead-event-date" label="Event date">
                  <Input id="lead-event-date" type="date" value={form.event_date} onChange={(e) => set('event_date', e.target.value)} />
                </Field>
              </>
            )}
            <Field id="lead-role" label="Contact’s role">
              <Input id="lead-role" value={form.contact_role} maxLength={120} onChange={(e) => set('contact_role', e.target.value)} placeholder="e.g. People lead" />
            </Field>
            <Field id="lead-type" label="Company type">
              <Pick id="lead-type" value={form.company_type} onChange={(v) => set('company_type', v)}
                options={[{ value: NONE as Form['company_type'], label: 'Not set' }, ...asOptions(COMPANY_TYPE_LABELS)]} />
            </Field>
          </div>
          <Field id="lead-website" label="Website" hint="If someone from here fills in the website form, they join this lead.">
            <Input id="lead-website" inputMode="url" value={form.website} onChange={(e) => set('website', e.target.value)} placeholder="acme.com" />
          </Field>
          <Field id="lead-why" label="Why them, why now?">
            <Textarea id="lead-why" rows={2} maxLength={1000} value={form.why_now} onChange={(e) => set('why_now', e.target.value)} placeholder="e.g. Raised a Series A in December" />
          </Field>
          <Field id="lead-mention" label="Mention when writing">
            <Input id="lead-mention" maxLength={300} value={form.mention} onChange={(e) => set('mention', e.target.value)} placeholder="e.g. your Series A" />
          </Field>
          <Field id="lead-research" label="Link to where you read it">
            <Input id="lead-research" inputMode="url" maxLength={1000} value={form.research_url} onChange={(e) => set('research_url', e.target.value)} />
          </Field>
          <Field id="lead-source" label="Campaign or source tag" hint="The part after ?source= in the link you sent them.">
            <Input id="lead-source" maxLength={50} value={form.source} onChange={(e) => set('source', e.target.value)} placeholder="outreach-jan27" />
          </Field>
        </>
      )}
    </FormDrawer>
  );
}
