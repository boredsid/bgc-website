import { useState } from 'react';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Textarea } from '@/components/ui/textarea';
import { NumberInput } from '@/components/NumberInput';
import {
  addDays, CHANNEL_LABELS, contactLabel, FOLLOW_UP_DAYS, formatDay, REASON_LABELS, shouldBeMain,
  type ClosedReason, type CorporateLead, type LeadChannel, type LeadContact, type LogKind,
} from '@/lib/corporateLead';
import { todayIstYmd } from '@/lib/guildPlan';
import { Choices } from './Choices';
import { ContactFields, EMPTY_CONTACT, hasContact } from './ContactFields';
import type { LogFields, NewContact } from './useLeadActions';

/** The ones that need a question answered. Junk and reopening are a single tap. */
export type AskedKind = Exclude<LogKind, 'junk' | 'reopened'>;

const TITLES: Record<AskedKind, string> = {
  wrote: 'We wrote to them',
  replied: 'They replied',
  proposal: 'Sent a proposal',
  booked: 'Booked',
  closed: 'Not going ahead',
  note: 'Add a note',
  follow_up: 'When to follow up',
};

const SAVE: Record<AskedKind, string> = {
  wrote: 'Log it', replied: 'Log it', proposal: 'Log it', booked: 'Mark as booked', closed: 'Close lead', note: 'Save note', follow_up: 'Save',
};

const NOTE_HINTS: Partial<Record<AskedKind, string>> = {
  wrote: 'e.g. Sent the second follow-up',
  replied: 'e.g. Wants a quote for 40 people in February',
  proposal: 'e.g. Two hours at their office, 5 crew',
  closed: 'e.g. Budget frozen until April',
  note: 'e.g. Their People lead is Priya, ask her first',
};

const WRITE_CHANNELS: LeadChannel[] = ['email', 'whatsapp', 'phone', 'linkedin', 'instagram', 'in_person'];
const asOptions = <T extends string>(labels: Record<T, string>, keys = Object.keys(labels) as T[]) => keys.map((value) => ({ value, label: labels[value] }));

/** The way we would most likely reach them. */
function likelyChannel(lead: CorporateLead | null, contact: LeadContact | undefined): LeadChannel {
  if (!lead) return 'email';
  if (lead.direction === 'inbound') return contact?.phone ? 'whatsapp' : 'email';
  if (!contact?.email) return contact?.phone ? 'whatsapp' : 'linkedin';
  return 'email';
}

/** In place of a contact's id. */
const SOMEONE_NEW = 'new';
const NOT_SURE = 'not_sure';

interface Props {
  kind: AskedKind;
  leads: CorporateLead[];
  saving: boolean;
  onClose: () => void;
  onSave: (fields: LogFields, actionId: string, newContact?: NewContact) => Promise<boolean>;
}

/** Mount it with a `key` per opening: its answers start fresh each time. */
export function LogLeadDialog({ kind, leads, saving, onClose, onSave }: Props) {
  const today = todayIstYmd();
  const [actionId] = useState(() => crypto.randomUUID());
  const lead = leads.length === 1 ? leads[0] : null;
  const contacts = lead?.contacts ?? [];
  const [who, setWho] = useState(() => contacts[0]?.id ?? NOT_SURE);
  const [newId] = useState(() => crypto.randomUUID());
  const [person, setPerson] = useState(EMPTY_CONTACT);
  /** Null until they touch the tick themselves. */
  const [main, setMain] = useState<boolean | null>(null);
  const [pickedChannel, setChannel] = useState<LeadChannel | null>(null);
  const [day, setDay] = useState(today);
  const [picked, setPicked] = useState<string | null>(null);
  const [amount, setAmount] = useState<number | null>(lead?.amount_inr ?? null);
  const [eventDate, setEventDate] = useState(lead?.event_date ?? '');
  const [reason, setReason] = useState<ClosedReason | null>(null);
  const [note, setNote] = useState('');
  const [problem, setProblem] = useState<string | null>(null);

  const notNow = kind === 'closed' && reason === 'not_now';
  const booked = lead?.status === 'won';
  const timed = kind === 'wrote' || kind === 'replied' || kind === 'proposal';
  // A reply often comes from someone we don't have yet, so that is always asked.
  const asksWho = lead !== null && (kind === 'replied' || (timed && contacts.length > 1));
  const isNew = asksWho && who === SOMEONE_NEW;
  const newIsMain = main ?? shouldBeMain(contacts, person.name);
  const channel = pickedChannel ?? likelyChannel(lead, contacts.find((c) => c.id === who));
  const suggested = timed ? addDays(day || today, FOLLOW_UP_DAYS[kind]) : null;
  const followUp = picked ?? (suggested && suggested < today ? today : suggested) ?? '';
  const asksFollowUp = (timed && !booked) || notNow || kind === 'follow_up';
  const quickDays = kind === 'follow_up' ? [1, 3, 7, 30] : notNow ? [30, 90, 180] : [3, 7, 14];

  async function save() {
    if (kind === 'closed' && !reason) return setProblem('Pick why it’s not going ahead.');
    if (kind === 'note' && !note.trim()) return setProblem('Write the note first.');
    if (isNew && !hasContact(person)) return setProblem('Enter their name, phone or email.');
    if (timed && (!day || day > today)) return setProblem('Pick today or an earlier day for when it happened.');
    if (asksFollowUp && !followUp) return setProblem(notNow ? 'Pick when to try them again.' : 'Pick a date for the follow-up.');
    if (asksFollowUp && followUp < today) return setProblem('Pick a follow-up date from today onwards.');
    setProblem(null);
    const saved = await onSave({
      kind,
      ...(kind === 'wrote' ? { channel } : {}),
      ...(isNew ? { contact_id: newId } : asksWho && who !== NOT_SURE ? { contact_id: who } : {}),
      ...(timed ? { happened_on: day } : {}),
      ...(asksFollowUp ? { follow_up_on: followUp } : {}),
      ...(kind === 'proposal' || kind === 'booked' ? { amount_inr: amount } : {}),
      ...(kind === 'booked' ? { event_date: eventDate || null } : {}),
      ...(kind === 'closed' ? { reason } : {}),
      ...(note.trim() ? { note: note.trim() } : {}),
    }, actionId, isNew ? { id: newId, ...person, is_main: newIsMain } : undefined);
    if (saved) onClose();
  }

  return (
    <Dialog open onOpenChange={(open) => { if (!open && !saving) onClose(); }}>
      <DialogContent className="sm:max-w-[460px] max-h-[88dvh] overflow-y-auto max-sm:top-auto max-sm:bottom-0 max-sm:left-0 max-sm:max-w-none max-sm:translate-x-0 max-sm:translate-y-0 max-sm:rounded-b-none max-sm:pb-[max(1.25rem,env(safe-area-inset-bottom))]">
        <DialogHeader className="text-left gap-1 pr-10">
          <DialogTitle className="sg text-[22px] font-bold text-[#1A1A1A] leading-snug">{TITLES[kind]}</DialogTitle>
          <DialogDescription className="text-[15px] text-[#5E574C]">
            {lead ? lead.company : `${leads.length} leads: ${leads.slice(0, 3).map((l) => l.company).join(', ')}${leads.length > 3 ? ` and ${leads.length - 3} more` : ''}`}
          </DialogDescription>
        </DialogHeader>

        <form className="space-y-4" onSubmit={(e) => { e.preventDefault(); void save(); }}>
          {kind === 'closed' && <Choices label="Why?" options={asOptions(REASON_LABELS)} value={reason} onChange={setReason} />}

          {asksWho && (
            <Choices
              label="Who?"
              options={[
                ...contacts.map((c) => ({ value: c.id, label: contactLabel(c) })),
                ...(contacts.length === 0 ? [{ value: NOT_SURE, label: 'Not sure' }] : []),
                ...(kind === 'replied' ? [{ value: SOMEONE_NEW, label: 'Someone new' }] : []),
              ]}
              value={who}
              onChange={setWho}
            />
          )}
          {isNew && (
            <div className="rounded-[14px] border border-[#E8DECF] bg-[#FFF8F0] px-3.5 pt-3.5 pb-1.5">
              <ContactFields
                value={{ ...person, is_main: newIsMain }}
                onChange={({ is_main, ...change }) => {
                  if (is_main !== undefined) setMain(is_main);
                  setPerson((p) => ({ ...p, ...change }));
                }}
                mainFixed={contacts.length === 0 ? 'The only contact is always the main one.' : undefined}
              />
            </div>
          )}

          {kind === 'wrote' && <Choices label="How?" options={asOptions(CHANNEL_LABELS, WRITE_CHANNELS)} value={channel} onChange={setChannel} />}

          {(kind === 'proposal' || kind === 'booked') && (
            <div className="space-y-1.5">
              <Label htmlFor="log-amount">{kind === 'booked' ? 'Booked for (₹)' : 'Amount (₹)'}</Label>
              <NumberInput id="log-amount" allowRupees value={amount} onChange={setAmount} placeholder="e.g. 1,50,000" />
              <p className="text-[13px] text-[#5E574C]">Before GST. Leave it empty if it isn’t settled.</p>
            </div>
          )}

          {kind === 'booked' && (
            <div className="space-y-1.5">
              <Label htmlFor="log-event-date">Event date</Label>
              <Input id="log-event-date" type="date" value={eventDate} onChange={(e) => setEventDate(e.target.value)} />
            </div>
          )}

          {timed && (
            <div className="space-y-1.5">
              <Label htmlFor="log-day">When?</Label>
              <Input id="log-day" type="date" max={today} value={day} onChange={(e) => setDay(e.target.value)} />
            </div>
          )}

          {asksFollowUp && (
            <div className="space-y-2">
              <Label htmlFor="log-follow-up">{notNow ? 'Try them again on' : 'Follow up on'}</Label>
              <Input id="log-follow-up" type="date" min={today} value={followUp} onChange={(e) => setPicked(e.target.value)} />
              <div className="flex flex-wrap gap-2">
                {quickDays.map((n) => {
                  const date = addDays(today, n);
                  return (
                    <Button key={n} type="button" size="sm" variant={followUp === date ? 'default' : 'outline'} onClick={() => setPicked(date)}>
                      {n === 1 ? 'Tomorrow' : n === 7 ? 'In a week' : n === 14 ? 'In two weeks' : n >= 30 ? (n === 30 ? 'In a month' : `In ${n / 30} months`) : `In ${n} days`}
                    </Button>
                  );
                })}
              </div>
              {followUp && <p className="text-[14px] text-[#5E574C]">Shows in To do on {formatDay(followUp, { weekday: true, today })}.</p>}
            </div>
          )}

          {kind !== 'follow_up' && (
            <div className="space-y-1.5">
              <Label htmlFor="log-note">{kind === 'note' ? 'Note' : kind === 'replied' ? 'What did they say? (optional)' : 'Note (optional)'}</Label>
              <Textarea id="log-note" value={note} onChange={(e) => setNote(e.target.value)} placeholder={NOTE_HINTS[kind]} maxLength={4000} rows={kind === 'note' ? 4 : 2} />
            </div>
          )}

          {problem && <p role="alert" className="text-[15px] font-semibold text-[#991B1B]">{problem}</p>}

          <div className="grid grid-cols-2 gap-2 sm:flex sm:justify-end">
            <Button type="button" variant="outline" disabled={saving} onClick={onClose}>Cancel</Button>
            <Button type="submit" disabled={saving}>{saving ? 'Saving…' : kind === 'closed' && leads.length > 1 ? `Close ${leads.length} leads` : SAVE[kind]}</Button>
          </div>
        </form>
      </DialogContent>
    </Dialog>
  );
}
