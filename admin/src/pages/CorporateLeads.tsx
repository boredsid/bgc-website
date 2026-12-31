import { useCallback, useEffect, useMemo, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import { Plus, Search } from 'lucide-react';
import { ContactFormDrawer } from '@/components/corporate/ContactFormDrawer';
import { CorporateHeader } from '@/components/corporate/CorporateHeader';
import { LeadFormDrawer } from '@/components/corporate/LeadFormDrawer';
import { LeadSheet } from '@/components/corporate/LeadSheet';
import { LogLeadDialog, type AskedKind } from '@/components/corporate/LogLeadDialog';
import { useLeadActions } from '@/components/corporate/useLeadActions';
import { FilterPills, StatusChip } from '@/components/fr';
import { Button } from '@/components/ui/button';
import { Checkbox } from '@/components/ui/checkbox';
import { Input } from '@/components/ui/input';
import { ApiError, fetchAdmin } from '@/lib/api';
import {
  DIRECTION_LABELS, followUpText, inView, isDue, LEAD_VIEWS, leadLine, matchesSearch, sameCompany, sortForView, stageOf,
  type CorporateLead, type LeadContact, type LeadDirection, type LeadView,
} from '@/lib/corporateLead';
import { todayIstYmd } from '@/lib/guildPlan';
import { useRevalidate } from '@/lib/revalidate';
import { cn } from '@/lib/utils';

type Who = 'all' | LeadDirection;

const EMPTY: Record<LeadView, string> = {
  todo: 'Nothing to do today. New enquiries from the website and follow-ups that fall due show up here.',
  not_contacted: 'No companies waiting for a first message. Add one with “Add lead”.',
  in_progress: 'Nobody in progress. A lead moves here once you log that you wrote to them.',
  booked: 'No bookings yet.',
  closed: 'Nothing closed yet.',
};

function LeadRow({ lead, today, showStage, showDirection, selecting, selected, onToggle, onOpen, onLog }: {
  lead: CorporateLead;
  today: string;
  /** Off when the list already says it for every row. */
  showStage: boolean;
  showDirection: boolean;
  selecting: boolean;
  selected: boolean;
  onToggle: () => void;
  onOpen: () => void;
  onLog: () => void;
}) {
  const stage = stageOf(lead);
  const due = isDue(lead, today);
  return (
    <li className={cn('relative flex items-center gap-3 border-b border-[#F0E8DC] last:border-b-0 first:rounded-t-[14px] last:rounded-b-[14px]', selected ? 'bg-[#FFF4EA]' : 'hover:bg-[#FBF7F1]')}>
      {selecting && (
        <label className="pl-4 py-4 -mr-1 cursor-pointer">
          <Checkbox checked={selected} onCheckedChange={onToggle} aria-label={`Select ${lead.company}`} className="size-5" />
        </label>
      )}
      <button
        type="button"
        onClick={selecting ? onToggle : onOpen}
        className={cn('flex-1 min-w-0 text-left py-3 pr-4 cursor-pointer outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-[#F47B20] rounded-[14px]', selecting ? 'pl-1' : 'pl-4')}
      >
        <span className="flex flex-wrap items-center gap-x-2 gap-y-1">
          <span className="text-[17px] font-semibold text-[#1A1A1A] leading-snug [overflow-wrap:anywhere]">{lead.company}</span>
          {showStage && <StatusChip tone={stage.tone}>{stage.label}</StatusChip>}
          {lead.past_client && <StatusChip tone="confirmed">Past client</StatusChip>}
        </span>
        <span className="block text-[15px] text-[#5E574C] leading-snug mt-0.5 line-clamp-2">
          {[showDirection ? DIRECTION_LABELS[lead.direction] : '', leadLine(lead)].filter(Boolean).join(' · ')}
        </span>
        {lead.next_follow_up_on && lead.status !== 'lost' && (
          <span className={cn('block text-[15px] leading-snug mt-0.5', due ? 'font-semibold text-[#9A3F05]' : 'text-[#5E574C]')}>{followUpText(lead.next_follow_up_on, today)}</span>
        )}
      </button>
      {!selecting && lead.status !== 'won' && lead.status !== 'junk' && (
        <Button type="button" variant="outline" className="mr-4 shrink-0" aria-label={`Log a message to ${lead.company}`} onClick={onLog}>Log</Button>
      )}
    </li>
  );
}

export default function CorporateLeads() {
  const [params, setParams] = useSearchParams();
  const [leads, setLeads] = useState<CorporateLead[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [view, setView] = useState<LeadView>('todo');
  const [who, setWho] = useState<Who>('all');
  const [search, setSearch] = useState('');
  const [selecting, setSelecting] = useState(false);
  const [picked, setPicked] = useState<Set<string>>(new Set());
  const [asking, setAsking] = useState<{ kind: AskedKind; leads: CorporateLead[]; opening: number } | null>(null);
  const [form, setForm] = useState<{ lead: CorporateLead | null; opening: number } | null>(null);
  const [contactForm, setContactForm] = useState<{ lead: CorporateLead; contact: LeadContact | null; opening: number } | null>(null);

  // Links in old alert emails say ?enquiry=.
  const openId = params.get('lead') ?? params.get('enquiry');
  const open = (id: string | null) => setParams(id ? { lead: id } : {}, { replace: openId !== null });

  const load = useCallback(async () => {
    try {
      const data = await fetchAdmin<{ leads: CorporateLead[] }>('/api/admin/corporate-leads');
      setLeads(data.leads);
      setError(null);
    } catch (e) {
      setError(e instanceof ApiError ? e.message : 'The leads didn’t load.');
    }
  }, []);
  useEffect(() => { void load(); }, [load]);
  useRevalidate(load);

  const merge = useCallback((changed: CorporateLead[]) => {
    setLeads((list) => {
      const next = new Map(changed.map((l) => [l.id, l]));
      const kept = (list ?? []).map((l) => next.get(l.id) ?? l);
      return [...changed.filter((l) => !kept.some((k) => k.id === l.id)), ...kept];
    });
  }, []);
  const { log, undo, saving } = useLeadActions(merge);

  const today = todayIstYmd();
  const matching = useMemo(
    () => (leads ?? []).filter((l) => (who === 'all' || l.direction === who) && matchesSearch(l, search)),
    [leads, who, search],
  );
  // A search looks everywhere: you may not remember which list a company is in.
  const searching = search.trim() !== '';
  const shown = useMemo(
    () => (searching ? [...matching].sort((a, b) => a.company.localeCompare(b.company)) : sortForView(matching.filter((l) => inView(l, view, today)), view)),
    [matching, searching, view, today],
  );
  const chosen = shown.filter((l) => picked.has(l.id));
  const unanswered = (leads ?? []).filter((l) => l.status === 'new' && l.direction === 'inbound').length;
  const notContacted = matching.filter((l) => inView(l, 'not_contacted', today)).length;

  const ask = (kind: AskedKind, list: CorporateLead[]) => setAsking({ kind, leads: list, opening: Date.now() });
  function stopSelecting() {
    setSelecting(false);
    setPicked(new Set());
  }
  function toggle(id: string) {
    setPicked((cur) => {
      const next = new Set(cur);
      if (!next.delete(id)) next.add(id);
      return next;
    });
  }

  const opened = openId ? leads?.find((l) => l.id === openId) ?? null : null;

  return (
    <div className="space-y-4 max-w-[900px]">
      <CorporateHeader
        subtitle="Companies that contacted us, and companies we’re contacting."
        badges={unanswered > 0 ? <StatusChip tone="needs">{unanswered} new</StatusChip> : undefined}
        actions={<Button type="button" onClick={() => setForm({ lead: null, opening: Date.now() })}><Plus />Add lead</Button>}
      />

      <div className="space-y-3">
        <FilterPills<LeadView>
          ariaLabel="Which leads"
          value={view}
          onChange={(v) => { setView(v); setSearch(''); stopSelecting(); }}
          options={LEAD_VIEWS.map((v) => ({ ...v, count: matching.filter((l) => inView(l, v.value, today)).length }))}
        />
        <div className="flex flex-wrap items-center gap-2">
          <div role="group" aria-label="Who started it" className="inline-flex rounded-xl bg-[#EDE3D3] p-1 gap-1">
            {(['all', 'inbound', 'outbound'] as const).map((w) => (
              <button
                key={w}
                type="button"
                aria-pressed={who === w}
                onClick={() => setWho(w)}
                className={cn('min-h-[36px] px-3 rounded-lg text-[15px] cursor-pointer outline-none focus-visible:ring-2 focus-visible:ring-[#F47B20]', who === w ? 'bg-white text-[#1A1A1A] font-bold' : 'text-[#5E574C] font-medium')}
              >
                {w === 'all' ? 'All' : DIRECTION_LABELS[w]}
              </button>
            ))}
          </div>
          <div className="relative flex-1 min-w-[180px]">
            <Search className="absolute left-3 top-1/2 -translate-y-1/2 h-4 w-4 text-[#5E574C]" aria-hidden="true" />
            <Input type="search" aria-label="Search leads" placeholder="Company, name, email or phone" value={search} onChange={(e) => setSearch(e.target.value)} className="pl-9 h-11" />
          </div>
          {(selecting || shown.length > 1) && (
            <Button type="button" variant="outline" onClick={() => (selecting ? stopSelecting() : setSelecting(true))}>{selecting ? 'Done' : 'Select'}</Button>
          )}
        </div>
      </div>

      {error && (
        <div role="alert" className="fr-card p-4 flex items-center justify-between gap-3 text-[#991B1B]">
          <span>{error}</span>
          <Button type="button" size="sm" variant="outline" onClick={() => void load()}>Try again</Button>
        </div>
      )}
      {!leads && !error && <div className="h-56 fr-card animate-pulse" />}

      {leads && shown.length === 0 && (
        <div className="fr-card p-8 text-center text-[#5E574C] space-y-3">
          <p>{searching ? `No lead matches “${search.trim()}”.` : EMPTY[view]}</p>
          {!searching && view === 'todo' && notContacted > 0 && (
            <Button type="button" variant="outline" onClick={() => setView('not_contacted')}>
              See {notContacted} not contacted yet
            </Button>
          )}
        </div>
      )}

      {shown.length > 0 && (
        <ul className="fr-card" aria-label="Leads">
          {shown.map((l) => (
            <LeadRow
              key={l.id}
              lead={l}
              today={today}
              showStage={searching || (view !== 'not_contacted' && view !== 'booked')}
              showDirection={searching || (who === 'all' && view !== 'not_contacted')}
              selecting={selecting}
              selected={selecting && picked.has(l.id)}
              onToggle={() => toggle(l.id)}
              onOpen={() => open(l.id)}
              onLog={() => ask('wrote', [l])}
            />
          ))}
        </ul>
      )}

      {selecting && (
        <div className="sticky bottom-3 z-20 fr-card p-3 shadow-[0_8px_24px_rgba(26,26,26,0.14)] flex flex-wrap items-center gap-2">
          <span className="font-bold text-[15px] mr-1" aria-live="polite">{chosen.length} selected</span>
          <Button type="button" size="sm" variant="outline" onClick={() => setPicked(chosen.length === shown.length ? new Set() : new Set(shown.map((l) => l.id)))}>
            {chosen.length === shown.length ? 'Select none' : `Select all ${shown.length}`}
          </Button>
          <div className="flex gap-2 sm:ml-auto">
            <Button type="button" size="sm" disabled={chosen.length === 0} onClick={() => ask('wrote', chosen)}>We wrote to them</Button>
            <Button type="button" size="sm" variant="outline" disabled={chosen.length === 0} onClick={() => ask('closed', chosen)}>Not going ahead</Button>
          </div>
        </div>
      )}

      {openId && (
        <LeadSheet
          key={openId}
          leadId={openId}
          known={opened}
          others={opened ? sameCompany(leads ?? [], opened.company, opened.id) : []}
          saving={saving}
          onClose={() => open(null)}
          onOpen={open}
          onAsk={(kind, lead) => ask(kind, [lead])}
          onLog={(lead, fields) => void log([lead.id], fields)}
          onUndo={(actionId, lead) => void undo(actionId, [lead.id])}
          onEdit={(lead) => setForm({ lead, opening: Date.now() })}
          onContact={(lead, contact) => setContactForm({ lead, contact, opening: Date.now() })}
        />
      )}

      {form && (
        <LeadFormDrawer
          key={form.opening}
          lead={form.lead}
          leads={leads ?? []}
          onClose={() => setForm(null)}
          onOpen={(id) => { setForm(null); open(id); }}
          onSaved={(lead) => {
            merge([lead]);
            setForm(null);
            if (!form.lead) open(lead.id);
          }}
        />
      )}

      {contactForm && (
        <ContactFormDrawer
          key={contactForm.opening}
          lead={contactForm.lead}
          contact={contactForm.contact}
          onClose={() => setContactForm(null)}
          onSaved={(lead) => { merge([lead]); setContactForm(null); }}
        />
      )}

      {asking && (
        <LogLeadDialog
          key={asking.opening}
          kind={asking.kind}
          leads={asking.leads}
          saving={saving}
          onClose={() => setAsking(null)}
          onSave={async (fields, actionId, newContact) => {
            const saved = await log(asking.leads.map((l) => l.id), fields, actionId, newContact);
            if (saved) stopSelecting();
            return saved;
          }}
        />
      )}
    </div>
  );
}
