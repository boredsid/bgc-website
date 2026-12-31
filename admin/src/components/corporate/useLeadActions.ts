import { useState } from 'react';
import { toast } from 'sonner';
import type { ContactValues } from './ContactFields';
import { fetchAdmin, showApiError } from '@/lib/api';
import { followUpText, REASON_LABELS, type ClosedReason, type CorporateLead, type LeadChannel, type LogKind } from '@/lib/corporateLead';

export interface LogFields {
  kind: LogKind;
  channel?: LeadChannel | null;
  note?: string;
  happened_on?: string;
  follow_up_on?: string | null;
  amount_inr?: number | null;
  event_date?: string | null;
  reason?: ClosedReason | null;
  /** Who it was with. Left out, the main contact. */
  contact_id?: string;
}

/** Someone we don't have yet, to add before logging what they said. */
export type NewContact = { id: string } & ContactValues;

function doneText(kind: LogKind, leads: CorporateLead[], fields: LogFields): string {
  const [first] = leads;
  const who = leads.length === 1 ? first.company : `${leads.length} leads`;
  const next = first?.next_follow_up_on && leads.every((l) => l.next_follow_up_on === first.next_follow_up_on)
    ? ` ${followUpText(first.next_follow_up_on)}.` : '';
  switch (kind) {
    case 'wrote': return `Logged for ${who}.${next}`;
    case 'replied': return `${who} replied.${next}`;
    case 'proposal': return `Proposal logged for ${who}.${next}`;
    case 'booked': return `${who} booked!`;
    case 'closed': return `Closed ${who}${fields.reason ? `: ${REASON_LABELS[fields.reason].toLowerCase()}` : ''}.`;
    case 'reopened': return `Reopened ${who}.${next}`;
    case 'junk': return `${who} marked as junk.`;
    case 'note': return `Note saved for ${who}.`;
    case 'follow_up': return `Date changed for ${who}.${next}`;
  }
}

export async function addContact(leadId: string, contact: NewContact): Promise<CorporateLead> {
  const { lead } = await fetchAdmin<{ lead: CorporateLead }>(`/api/admin/corporate-leads/${leadId}/contacts`, {
    method: 'POST', body: JSON.stringify(contact),
  });
  return lead;
}

/** Logging and undoing. `onLeads` gets the leads as they now stand. */
export function useLeadActions(onLeads: (leads: CorporateLead[]) => void) {
  const [saving, setSaving] = useState(false);

  async function undo(actionId: string, ids: string[]): Promise<boolean> {
    try {
      const { leads, undone } = await fetchAdmin<{ leads: CorporateLead[]; undone: number }>('/api/admin/corporate-leads/undo', {
        method: 'POST', body: JSON.stringify({ action_id: actionId, lead_ids: ids }),
      });
      onLeads(leads);
      toast.success(undone === ids.length ? 'Undone' : `Undone for ${undone} of ${ids.length}. The rest have moved on since.`);
      return true;
    } catch (err) {
      showApiError(err);
      return false;
    }
  }

  /**
   * `actionId` and the new contact's id stay the same when a failed save is tried
   * again, so neither can be saved twice.
   */
  async function log(ids: string[], fields: LogFields, actionId: string = crypto.randomUUID(), newContact?: NewContact): Promise<boolean> {
    setSaving(true);
    try {
      if (newContact) onLeads([await addContact(ids[0], newContact)]);
      const { leads } = await fetchAdmin<{ leads: CorporateLead[] }>('/api/admin/corporate-leads/log', {
        method: 'POST', body: JSON.stringify({ action_id: actionId, lead_ids: ids, ...fields }),
      });
      onLeads(leads);
      toast.success(doneText(fields.kind, leads, fields), {
        duration: 8000,
        action: { label: 'Undo', onClick: () => { void undo(actionId, ids); } },
      });
      return true;
    } catch (err) {
      showApiError(err);
      return false;
    } finally {
      setSaving(false);
    }
  }

  return { log, undo, saving };
}
