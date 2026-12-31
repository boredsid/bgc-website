import { Mail, MessageCircle, Phone } from 'lucide-react';
import { StatusChip } from '@/components/fr';
import { Button } from '@/components/ui/button';
import {
  contactLabel, contactLastWord, contactRole, leadMailto, leadWhatsappMessage,
  type CorporateLead, type LeadContact, type LeadHistoryEntry,
} from '@/lib/corporateLead';
import { formatPhoneDisplay, telHref, whatsappDirectUrl } from '@/lib/whatsapp';

interface Props {
  lead: CorporateLead;
  history: LeadHistoryEntry[];
  onEdit: (contact: LeadContact) => void;
}

/** Everyone we talk to at the company, the main contact first. */
export function LeadContacts({ lead, history, onEdit }: Props) {
  const reachable = lead.contacts.some((c) => c.phone || c.email);
  return (
    <>
      {lead.contacts.length > 0 && (
        <ul aria-label="Contacts" className="fr-card divide-y divide-[#F0E8DC]">
          {lead.contacts.map((c) => {
            const label = contactLabel(c);
            const details = [c.phone && formatPhoneDisplay(c.phone), c.email].filter((d) => d && d !== label);
            const lastWord = contactLastWord(c.id, history);
            return (
              <li key={c.id} className="p-3.5 space-y-2.5">
                <div className="flex items-start justify-between gap-3">
                  <div className="min-w-0 space-y-0.5 [overflow-wrap:anywhere]">
                    <p className="flex flex-wrap items-center gap-x-2 gap-y-1 text-[16px] font-semibold text-[#1A1A1A]">
                      {label}
                      {c.is_main && lead.contacts.length > 1 && <StatusChip>Main</StatusChip>}
                    </p>
                    {contactRole(c) && <p className="text-[15px] text-[#5E574C]">{contactRole(c)}</p>}
                    {details.map((d) => <p key={d} className="text-[15px] text-[#1A1A1A]">{d}</p>)}
                    {lastWord && <p className="text-[14px] text-[#5E574C]">{lastWord}</p>}
                  </div>
                  <Button type="button" size="sm" variant="outline" aria-label={`Edit ${label}`} onClick={() => onEdit(c)}>Edit</Button>
                </div>
                {(c.phone || c.email) && (
                  <div className="flex flex-wrap gap-2">
                    {c.phone && (
                      <>
                        <Button asChild variant="outline"><a aria-label={`WhatsApp ${label}`} href={whatsappDirectUrl(c.phone, leadWhatsappMessage(lead, c))} target="_blank" rel="noopener noreferrer"><MessageCircle />WhatsApp</a></Button>
                        <Button asChild variant="outline"><a aria-label={`Call ${label}`} href={telHref(c.phone)}><Phone />Call</a></Button>
                      </>
                    )}
                    {c.email && <Button asChild variant="outline"><a aria-label={`Email ${label}`} href={leadMailto(lead, c.email)}><Mail />Email</a></Button>}
                  </div>
                )}
              </li>
            );
          })}
        </ul>
      )}
      {!reachable && <p className="text-[15px] text-[#5E574C]">No phone or email yet. Try LinkedIn or the form on their website.</p>}
    </>
  );
}
