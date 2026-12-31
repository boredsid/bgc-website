import { useCallback, useEffect, useState, type ReactNode } from 'react';
import { ExternalLink, Mail, MessageCircle, Phone, X } from 'lucide-react';
import { StatusChip } from '@/components/fr';
import { Button } from '@/components/ui/button';
import { Sheet, SheetContent, SheetDescription, SheetHeader, SheetTitle } from '@/components/ui/sheet';
import { ApiError, fetchAdmin } from '@/lib/api';
import {
  BUDGET_LABELS, CHANNEL_LABELS, COMPANY_TYPE_LABELS, dayOf, DIRECTION_LABELS, followUpText, formatDay, formatPreferredMonth,
  historyTitle, isDue, lastWord, leadMailto, leadWhatsappMessage, stageOf, suggestClosing, VENUE_FOR_US,
  type CorporateLead, type LeadHistoryEntry,
} from '@/lib/corporateLead';
import { formatInr } from '@/lib/currency';
import { dismissedBy } from '@/lib/needsYou';
import { useRevalidate } from '@/lib/revalidate';
import { cn } from '@/lib/utils';
import { formatPhoneDisplay, telHref, whatsappDirectUrl } from '@/lib/whatsapp';
import { useWhoAmI } from '@/lib/whoami';
import type { AskedKind } from './LogLeadDialog';
import type { LogFields } from './useLeadActions';

function Fact({ label, children }: { label: string; children: ReactNode }) {
  return (
    <>
      <dt className="text-[#5E574C]">{label}</dt>
      <dd className="text-[#1A1A1A] min-w-0 [overflow-wrap:anywhere]">{children}</dd>
    </>
  );
}

function Block({ title, children, action }: { title: string; children: ReactNode; action?: ReactNode }) {
  return (
    <section className="space-y-2">
      <div className="flex items-center justify-between gap-3">
        <h3 className="sg text-[18px] font-bold text-[#1A1A1A]">{title}</h3>
        {action}
      </div>
      {children}
    </section>
  );
}

const Facts = ({ children }: { children: ReactNode }) => (
  <dl className="grid grid-cols-[92px_1fr] gap-x-3 gap-y-1.5 text-[15px]">{children}</dl>
);

/** What an entry adds under its title: the form, a note, or who the contact was before. */
function EntryBody({ entry }: { entry: LeadHistoryEntry }) {
  const f = entry.details.form;
  const was = entry.details.previous_contact;
  const lines = f ? [
    [f.contact_name, f.team_size ? `${f.team_size} people` : '', f.preferred_month ? formatPreferredMonth(f.preferred_month) : ''].filter(Boolean).join(' · '),
    [f.venue && f.venue !== 'not_sure' ? VENUE_FOR_US[f.venue] : '', f.budget_band && f.budget_band !== 'not_sure' ? BUDGET_LABELS[f.budget_band] : ''].filter(Boolean).join(' · '),
    f.source ? `Came from ${f.source}` : '',
  ].filter(Boolean) : [];
  // A role with no name is only who to look for, not someone we were talking to.
  const before = was && [was.name, was.name && was.role, was.email, was.phone && formatPhoneDisplay(was.phone)].filter(Boolean).join(', ');
  return (
    <>
      {lines.map((l) => <p key={l} className="text-[14px] text-[#5E574C]">{l}</p>)}
      {(f?.message || entry.body) && <p className="text-[15px] text-[#1A1A1A] whitespace-pre-wrap [overflow-wrap:anywhere]">{f?.message || entry.body}</p>}
      {before && <p className="text-[14px] text-[#5E574C]">The contact before was {before}.</p>}
    </>
  );
}

interface Props {
  leadId: string;
  /** From the list, so the panel isn't empty while the rest loads. */
  known: CorporateLead | null;
  others: CorporateLead[];
  saving: boolean;
  onClose: () => void;
  onOpen: (id: string) => void;
  onAsk: (kind: AskedKind, lead: CorporateLead) => void;
  onLog: (lead: CorporateLead, fields: LogFields) => void;
  onUndo: (actionId: string, lead: CorporateLead) => void;
  onEdit: (lead: CorporateLead) => void;
}

/** Everything about one lead, with what you can do next at the top. */
export function LeadSheet({ leadId, known, others, saving, onClose, onOpen, onAsk, onLog, onUndo, onEdit }: Props) {
  const me = useWhoAmI()?.email;
  const [loaded, setLoaded] = useState<{ lead: CorporateLead; history: LeadHistoryEntry[] } | null>(null);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    try {
      const data = await fetchAdmin<{ lead: CorporateLead; history: LeadHistoryEntry[] }>(`/api/admin/corporate-leads/${leadId}`);
      setLoaded(data);
      setError(null);
    } catch (e) {
      setError(e instanceof ApiError ? e.message : 'This lead didn’t load.');
    }
  }, [leadId]);
  useEffect(() => { void load(); }, [load]);
  useRevalidate(load);

  const mine = loaded?.lead.id === leadId ? loaded : null;
  // The list hears about a change first, so take whichever is newer.
  const lead = known && (!mine || known.updated_at > mine.lead.updated_at) ? known : mine?.lead ?? null;
  const history = mine?.history ?? [];
  const latest = history[0];
  const closed = lead ? ['won', 'lost', 'junk'].includes(lead.status) : false;

  return (
    <Sheet open onOpenChange={(open) => { if (!open) onClose(); }}>
      <SheetContent
        side="bottom"
        showCloseButton={false}
        className="!h-[100dvh] lg:!h-full lg:!right-0 lg:!left-auto lg:!top-0 lg:!bottom-0 lg:!w-full lg:!max-w-[560px] rounded-none flex flex-col gap-0 p-0 bg-[#FFF8F0] border-l border-[#E8DECF] shadow-[-20px_0_40px_rgba(26,26,26,0.12)]"
      >
        <SheetHeader className="px-4 pt-[max(0.875rem,env(safe-area-inset-top))] lg:px-6 lg:pt-5 pb-3.5 border-b border-[#E8DECF] bg-white shrink-0">
          <div className="flex items-start justify-between gap-3">
            <div className="min-w-0 flex-1 space-y-1.5">
              <SheetTitle className="sg text-[24px] font-bold text-[#1A1A1A] leading-tight [overflow-wrap:anywhere]">{lead?.company ?? 'Lead'}</SheetTitle>
              <SheetDescription className="sr-only">Details, history and next step for this lead</SheetDescription>
              {lead && (
                <div className="flex flex-wrap gap-1.5">
                  <StatusChip tone={stageOf(lead).tone}>{stageOf(lead).label}</StatusChip>
                  <StatusChip>{DIRECTION_LABELS[lead.direction]}</StatusChip>
                  {lead.past_client && <StatusChip tone="confirmed">Past client</StatusChip>}
                </div>
              )}
            </div>
            <button
              type="button"
              aria-label="Close"
              onClick={onClose}
              className="inline-flex size-11 lg:size-10 shrink-0 items-center justify-center rounded-[10px] border border-[#E3D8C6] bg-white text-[#1A1A1A] hover:bg-[#F5EFE5] cursor-pointer outline-none focus-visible:ring-2 focus-visible:ring-[#F47B20]"
            >
              <X className="h-[18px] w-[18px]" />
            </button>
          </div>
        </SheetHeader>

        <div className="flex-1 overflow-y-auto overflow-x-hidden px-4 lg:px-6 py-5 space-y-6 pb-[max(1.5rem,env(safe-area-inset-bottom))]">
          {error && (
            <div role="alert" className="fr-card p-4 flex items-center justify-between gap-3 text-[15px] text-[#991B1B]">
              <span>{error}</span>
              <Button type="button" size="sm" variant="outline" onClick={() => void load()}>Try again</Button>
            </div>
          )}
          {!lead && !error && <div className="h-56 fr-card animate-pulse" />}

          {lead && (
            <>
              <div className="fr-card p-4 space-y-3">
                <div className="flex items-start justify-between gap-3">
                  <div className="min-w-0">
                    <p className={cn('text-[17px] font-semibold', isDue(lead) && 'text-[#9A3F05]')}>
                      {lead.next_follow_up_on ? followUpText(lead.next_follow_up_on)
                        : lead.status === 'new' ? (lead.direction === 'inbound' ? 'Waiting for our first reply' : 'We haven’t written to them yet')
                          : lead.status === 'won' ? (lead.event_date ? `Event on ${formatDay(lead.event_date, { weekday: true })}` : 'Booked, no event date yet')
                            : lead.status === 'junk' ? 'Marked as junk' : 'Closed'}
                    </p>
                    {lastWord(lead) && <p className="text-[15px] text-[#5E574C]">{lastWord(lead)}</p>}
                  </div>
                  {lead.next_follow_up_on && (
                    <Button type="button" size="sm" variant="outline" disabled={saving} onClick={() => onAsk('follow_up', lead)}>Change date</Button>
                  )}
                </div>

                {suggestClosing(lead) && (
                  <div className="rounded-[10px] bg-[#FEF3C7] text-[#78350F] px-3 py-2.5 text-[15px] flex flex-wrap items-center justify-between gap-2">
                    <span>We’ve written {lead.unanswered_count} times with no reply.</span>
                    <Button type="button" size="sm" variant="outline" disabled={saving} onClick={() => onLog(lead, { kind: 'closed', reason: 'no_reply' })}>Close as no reply</Button>
                  </div>
                )}

                {closed ? (
                  <div className="grid grid-cols-2 gap-2">
                    <Button type="button" disabled={saving} onClick={() => onLog(lead, { kind: 'reopened' })}>Reopen</Button>
                    <Button type="button" variant="outline" disabled={saving} onClick={() => onAsk('note', lead)}>Add a note</Button>
                  </div>
                ) : (
                  <div className="space-y-2">
                    <p className="text-[14px] font-semibold text-[#5E574C]">What happened?</p>
                    <div className="grid grid-cols-2 gap-2">
                      <Button type="button" disabled={saving} variant={lead.status === 'new' ? 'default' : 'outline'} onClick={() => onAsk('wrote', lead)}>We wrote to them</Button>
                      <Button type="button" disabled={saving} variant="outline" onClick={() => onAsk('replied', lead)}>They replied</Button>
                      <Button type="button" disabled={saving} variant="outline" onClick={() => onAsk('proposal', lead)}>Sent a proposal</Button>
                      <Button type="button" disabled={saving} variant="outline" onClick={() => onAsk('booked', lead)}>Booked</Button>
                      <Button type="button" disabled={saving} variant="outline" onClick={() => onAsk('note', lead)}>Add a note</Button>
                      <Button type="button" disabled={saving} variant="outline" onClick={() => onAsk('closed', lead)}>Not going ahead</Button>
                    </div>
                  </div>
                )}
              </div>

              <Block title="Contact" action={<Button type="button" size="sm" variant="outline" onClick={() => onEdit(lead)}>Edit details</Button>}>
                {(lead.phone || lead.email) && (
                  <div className="flex flex-wrap gap-2">
                    {lead.phone && (
                      <>
                        <Button asChild variant="outline"><a href={whatsappDirectUrl(lead.phone, leadWhatsappMessage(lead))} target="_blank" rel="noopener noreferrer"><MessageCircle />WhatsApp</a></Button>
                        <Button asChild variant="outline"><a href={telHref(lead.phone)}><Phone />Call</a></Button>
                      </>
                    )}
                    {lead.email && <Button asChild variant="outline"><a href={leadMailto(lead)}><Mail />Email</a></Button>}
                  </div>
                )}
                <Facts>
                  <Fact label="Name">{lead.contact_name ?? 'Not known yet'}{lead.contact_role && (lead.contact_name ? `, ${lead.contact_role}` : ` (look for: ${lead.contact_role})`)}</Fact>
                  {lead.phone && <Fact label="Phone">{formatPhoneDisplay(lead.phone)}</Fact>}
                  {lead.email && <Fact label="Email">{lead.email}</Fact>}
                  {lead.website && <Fact label="Website"><a className="underline underline-offset-2" href={lead.website} target="_blank" rel="noopener noreferrer">{lead.website.replace(/^https?:\/\/(www\.)?/, '').replace(/\/$/, '')}</a></Fact>}
                </Facts>
                {!lead.phone && !lead.email && <p className="text-[15px] text-[#5E574C]">No phone or email yet. Try LinkedIn or the form on their website.</p>}
              </Block>

              <Block title="What they want">
                <Facts>
                  <Fact label="People">{lead.team_size ?? 'Not known yet'}</Fact>
                  <Fact label="When">{formatPreferredMonth(lead.preferred_month)}</Fact>
                  <Fact label="Where">{VENUE_FOR_US[lead.venue]}</Fact>
                  <Fact label="Budget">{BUDGET_LABELS[lead.budget_band]}</Fact>
                  {lead.amount_inr !== null && <Fact label={lead.status === 'won' ? 'Booked for' : 'Proposed'}>{formatInr(lead.amount_inr)}</Fact>}
                </Facts>
                {lead.message && <blockquote className="border-l-4 border-[#E8DECF] pl-3 text-[15px] text-[#1A1A1A] whitespace-pre-wrap [overflow-wrap:anywhere]">{lead.message}</blockquote>}
              </Block>

              <Block title="About this lead">
                <Facts>
                  <Fact label="Started by">{lead.direction === 'inbound' ? 'Them' : 'Us'} · {CHANNEL_LABELS[lead.channel]}</Fact>
                  {lead.company_type && <Fact label="Type">{COMPANY_TYPE_LABELS[lead.company_type]}</Fact>}
                  {lead.source && <Fact label={lead.direction === 'inbound' ? 'Came from' : 'Campaign'}>{lead.source}</Fact>}
                  {lead.past_client && <Fact label="Past events">{lead.past_client.events}, last on {formatDay(lead.past_client.last_event_date)}</Fact>}
                  {lead.why_now && <Fact label="Why them">{lead.why_now}</Fact>}
                  {lead.mention && <Fact label="Mention">{lead.mention}</Fact>}
                </Facts>
                {lead.research_url && lead.research_url.split(/\s+/).filter((u) => /^https?:\/\//.test(u)).map((u) => (
                  <a key={u} href={u} target="_blank" rel="noopener noreferrer" className="inline-flex items-center gap-1.5 text-[15px] font-semibold underline underline-offset-2 mr-4">
                    Where we read this<ExternalLink className="h-4 w-4" aria-hidden="true" />
                  </a>
                ))}
                {others.map((o) => (
                  <button key={o.id} type="button" onClick={() => onOpen(o.id)} className="block text-left min-h-[44px] text-[15px] font-semibold underline underline-offset-2 cursor-pointer">
                    There’s another lead for {o.company} ({stageOf(o).label})
                  </button>
                ))}
              </Block>

              <Block title="History">
                {!mine && !error && <div className="h-24 fr-card animate-pulse" />}
                {history.length > 0 && (
                  <ol className="fr-card divide-y divide-[#F0E8DC]">
                    {history.map((h) => (
                      <li key={h.id} className="p-3.5 flex items-start justify-between gap-3">
                        <div className="min-w-0 space-y-0.5">
                          <p className="text-[15px] font-semibold text-[#1A1A1A]">{historyTitle(h)}</p>
                          <EntryBody entry={h} />
                          <p className="text-[13px] text-[#5E574C]">{formatDay(dayOf(h.happened_at))}{h.created_by ? ` · by ${dismissedBy(h.created_by, me)}` : ''}</p>
                        </div>
                        {h === latest && h.kind !== 'added' && h.kind !== 'enquiry' && (
                          <Button type="button" size="sm" variant="outline" disabled={saving} aria-label={`Undo: ${historyTitle(h)}`} onClick={() => onUndo(h.action_id, lead)}>Undo</Button>
                        )}
                      </li>
                    ))}
                  </ol>
                )}
              </Block>

              {lead.status !== 'junk' && lead.status !== 'won' && (
                <Button type="button" variant="ghost" disabled={saving} onClick={() => onLog(lead, { kind: 'junk' })}>Mark as junk or spam</Button>
              )}
            </>
          )}
        </div>
      </SheetContent>
    </Sheet>
  );
}
