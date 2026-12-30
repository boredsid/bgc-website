import { useEffect, useMemo, useRef, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import { Mail, MessageCircle, Phone } from 'lucide-react';
import { fetchAdmin, ApiError, showApiError } from '@/lib/api';
import { Button } from '@/components/ui/button';
import { Textarea } from '@/components/ui/textarea';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { FilterPills, PageHeader, StatusChip } from '@/components/fr';
import { cn } from '@/lib/utils';
import { formatPhoneDisplay, telHref, whatsappDirectUrl } from '@/lib/whatsapp';
import {
  BUDGET_LABELS,
  ENQUIRY_STAGES,
  OPEN_STAGES,
  VENUE_LABELS,
  enquiryMailto,
  enquiryWhatsappMessage,
  formatPreferredMonth,
  formatReceived,
  stageMeta,
  type CorporateEnquiry,
  type EnquiryStatus,
} from '@/lib/corporateEnquiry';
import { toast } from 'sonner';

type View = 'open' | 'won' | 'lost' | 'junk';

function inView(e: CorporateEnquiry, view: View): boolean {
  if (view === 'open') return OPEN_STAGES.includes(e.status);
  return e.status === view;
}

function EnquiryCard({
  enquiry,
  opened,
  onChanged,
}: {
  enquiry: CorporateEnquiry;
  /** The one a link from Home was about. */
  opened: boolean;
  onChanged: (next: CorporateEnquiry) => void;
}) {
  const [notes, setNotes] = useState(enquiry.admin_notes ?? '');
  const [saving, setSaving] = useState(false);
  const card = useRef<HTMLElement>(null);
  const stage = stageMeta(enquiry.status);
  const notesDirty = notes.trim() !== (enquiry.admin_notes ?? '');

  useEffect(() => {
    if (opened) card.current?.scrollIntoView({ block: 'center' });
  }, [opened]);

  async function save(patch: { status?: EnquiryStatus; admin_notes?: string }, done: string) {
    setSaving(true);
    try {
      const data = await fetchAdmin<{ enquiry: CorporateEnquiry }>(
        `/api/admin/corporate-enquiries/${enquiry.id}`,
        { method: 'PATCH', body: JSON.stringify(patch) },
      );
      onChanged(data.enquiry);
      toast.success(done);
    } catch (err) {
      showApiError(err);
    } finally {
      setSaving(false);
    }
  }

  const facts = [
    `${enquiry.team_size} people`,
    formatPreferredMonth(enquiry.preferred_month),
    VENUE_LABELS[enquiry.venue],
  ];

  return (
    <article ref={card} className={cn('fr-card p-4 space-y-3', opened && 'ring-2 ring-[#F47B20]')}>
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div className="min-w-0">
          <h2 className="sg text-[20px] font-bold leading-tight text-[#1A1A1A]">{enquiry.company}</h2>
          <p className="text-[15px] text-[#3B362F]">{facts.join(' · ')}</p>
        </div>
        <StatusChip tone={stage.tone}>{stage.label}</StatusChip>
      </div>

      <dl className="grid grid-cols-[auto_1fr] gap-x-3 gap-y-1 text-[15px]">
        <dt className="text-[#5E574C]">Contact</dt>
        <dd className="text-[#1A1A1A] font-semibold">{enquiry.name}</dd>
        <dt className="text-[#5E574C]">Phone</dt>
        <dd>{formatPhoneDisplay(enquiry.phone)}</dd>
        <dt className="text-[#5E574C]">Email</dt>
        <dd className="break-all">{enquiry.email}</dd>
        <dt className="text-[#5E574C]">Budget</dt>
        <dd>{BUDGET_LABELS[enquiry.budget_band]}</dd>
        <dt className="text-[#5E574C]">Came from</dt>
        <dd>{enquiry.source ? enquiry.source : 'Direct (no source tag)'}</dd>
        <dt className="text-[#5E574C]">Received</dt>
        <dd>{formatReceived(enquiry.created_at)}</dd>
      </dl>

      {enquiry.message && (
        <blockquote className="border-l-4 border-[#E8DECF] pl-3 text-[15px] text-[#1A1A1A] whitespace-pre-wrap">
          {enquiry.message}
        </blockquote>
      )}

      <div className="flex flex-wrap gap-2">
        <Button asChild size="sm">
          <a href={whatsappDirectUrl(enquiry.phone, enquiryWhatsappMessage(enquiry))} target="_blank" rel="noopener noreferrer">
            <MessageCircle className="h-4 w-4" />
            WhatsApp
          </a>
        </Button>
        <Button asChild size="sm" variant="outline">
          <a href={telHref(enquiry.phone)}>
            <Phone className="h-4 w-4" />
            Call
          </a>
        </Button>
        <Button asChild size="sm" variant="outline">
          <a href={enquiryMailto(enquiry)}>
            <Mail className="h-4 w-4" />
            Email
          </a>
        </Button>
      </div>

      <div className="grid gap-3 sm:grid-cols-[220px_1fr] items-start">
        <div className="space-y-1">
          <label className="text-[13px] font-semibold text-[#5E574C]" htmlFor={`stage-${enquiry.id}`}>Stage</label>
          <Select
            value={enquiry.status}
            disabled={saving}
            onValueChange={(v) => {
              const next = v as EnquiryStatus;
              if (next !== enquiry.status) save({ status: next }, `Moved to ${stageMeta(next).label}`);
            }}
          >
            <SelectTrigger id={`stage-${enquiry.id}`} className="bg-white border-[#CDBFA9] min-h-[44px] w-full">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              {ENQUIRY_STAGES.map((s) => (
                <SelectItem key={s.value} value={s.value}>{s.label}</SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>
        <div className="space-y-1">
          <label className="text-[13px] font-semibold text-[#5E574C]" htmlFor={`notes-${enquiry.id}`}>Notes</label>
          <Textarea
            id={`notes-${enquiry.id}`}
            value={notes}
            onChange={(e) => setNotes(e.target.value)}
            placeholder="e.g. Called 23 Dec, sending a quote for 40 people"
            maxLength={4000}
            rows={2}
            className="bg-white border-[#CDBFA9]"
          />
          {notesDirty && (
            <Button type="button" size="sm" disabled={saving} onClick={() => save({ admin_notes: notes }, 'Notes saved')}>
              Save notes
            </Button>
          )}
        </div>
      </div>
    </article>
  );
}

export default function CorporateEnquiries() {
  const [enquiries, setEnquiries] = useState<CorporateEnquiry[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [view, setView] = useState<View>('open');
  const openedId = useSearchParams()[0].get('enquiry');

  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        const data = await fetchAdmin<{ enquiries: CorporateEnquiry[] }>('/api/admin/corporate-enquiries?include_junk=1');
        if (cancelled) return;
        const list = data.enquiries || [];
        setEnquiries(list);
        const opened = list.find((e) => e.id === openedId);
        if (opened) setView((['open', 'won', 'lost', 'junk'] as View[]).find((v) => inView(opened, v)) ?? 'open');
      } catch (e) {
        if (!cancelled) setError(e instanceof ApiError ? e.message : 'Could not load enquiries');
      } finally {
        if (!cancelled) setLoading(false);
      }
    })();
    return () => { cancelled = true; };
  }, [openedId]);

  const counts = useMemo(() => {
    const c: Record<View, number> = { open: 0, won: 0, lost: 0, junk: 0 };
    for (const e of enquiries) {
      for (const v of Object.keys(c) as View[]) if (inView(e, v)) c[v] += 1;
    }
    return c;
  }, [enquiries]);

  const newCount = enquiries.filter((e) => e.status === 'new').length;
  const shown = enquiries.filter((e) => inView(e, view));

  function replace(next: CorporateEnquiry) {
    setEnquiries((list) => list.map((e) => (e.id === next.id ? next : e)));
  }

  return (
    <div className="space-y-5 max-w-[900px]">
      <PageHeader
        room="Events"
        back={{ to: '/events/corporate', label: 'Corporate showcase' }}
        title="Corporate enquiries"
        subtitle="From the “Plan your event” form on boardgamecompany.in/corporate. Newest first."
        badges={newCount > 0 ? <StatusChip tone="needs">{newCount} new</StatusChip> : undefined}
      />

      <FilterPills<View>
        ariaLabel="Which enquiries"
        value={view}
        onChange={setView}
        options={[
          { value: 'open', label: 'Open', count: counts.open },
          { value: 'won', label: 'Booked', count: counts.won },
          { value: 'lost', label: 'Not going ahead', count: counts.lost },
          { value: 'junk', label: 'Junk', count: counts.junk },
        ]}
      />

      {error && <div className="fr-card p-4 text-[#991B1B]">{error}</div>}
      {loading && <div className="h-56 fr-card animate-pulse" />}

      {!loading && !error && shown.length === 0 && (
        <div className="fr-card p-8 text-center text-[#5E574C]">
          {view === 'open'
            ? 'No open enquiries. New ones from the website will show up here, and you’ll get an email for each.'
            : 'Nothing here yet.'}
        </div>
      )}

      <div className="space-y-4">
        {shown.map((e) => (
          <EnquiryCard key={e.id} enquiry={e} opened={e.id === openedId} onChanged={replace} />
        ))}
      </div>
    </div>
  );
}
