import { useState } from 'react';
import { toast } from 'sonner';
import { ConfirmDialog } from '@/components/ConfirmDialog';
import { FormDrawer } from '@/components/FormDrawer';
import { Button } from '@/components/ui/button';
import { ApiError, fetchAdmin } from '@/lib/api';
import { contactLabel, shouldBeMain, type CorporateLead, type LeadContact } from '@/lib/corporateLead';
import { ContactFields, EMPTY_CONTACT, hasContact } from './ContactFields';
import { addContact } from './useLeadActions';

interface Props {
  lead: CorporateLead;
  /** The person being edited; null to add one. */
  contact: LeadContact | null;
  onClose: () => void;
  onSaved: (lead: CorporateLead) => void;
}

/** Mount it with a `key` per opening. */
export function ContactFormDrawer({ lead, contact, onClose, onSaved }: Props) {
  const [id] = useState(() => contact?.id ?? crypto.randomUUID());
  const [start] = useState(() => (contact
    ? { name: contact.name ?? '', role: contact.role ?? '', phone: contact.phone ?? '', email: contact.email ?? '' }
    : EMPTY_CONTACT));
  const [form, setForm] = useState(start);
  /** Null until they touch the tick themselves. */
  const [main, setMain] = useState<boolean | null>(null);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [removing, setRemoving] = useState(false);

  const others = lead.contacts.filter((c) => c.id !== contact?.id);
  const isMain = main ?? (contact ? contact.is_main : shouldBeMain(lead.contacts, form.name));
  const mainFixed = others.length === 0 ? 'The only contact is always the main one.'
    : contact?.is_main ? 'To change this, edit someone else and make them the main contact.' : undefined;
  const label = contact ? contactLabel(contact) : '';
  // The database picks the same one: whoever was added first.
  const next = contact?.is_main ? [...others].sort((a, b) => Date.parse(a.created_at) - Date.parse(b.created_at))[0] : undefined;
  const path = `/api/admin/corporate-leads/${lead.id}/contacts/${id}`;

  async function send(request: () => Promise<CorporateLead>, done: string) {
    setSaving(true);
    setError(null);
    try {
      const saved = await request();
      toast.success(done);
      onSaved(saved);
    } catch (e) {
      setError(e instanceof ApiError ? e.message : 'That didn’t save. Try again.');
    } finally {
      setSaving(false);
    }
  }

  function save() {
    if (!hasContact(form)) return setError('Enter a name, role, phone or email.');
    const values = { ...form, is_main: isMain };
    void send(
      () => (contact
        ? fetchAdmin<{ lead: CorporateLead }>(path, { method: 'PATCH', body: JSON.stringify(values) }).then((r) => r.lead)
        : addContact(lead.id, { id, ...values })),
      contact ? 'Saved' : `Added to ${lead.company}`,
    );
  }

  function remove() {
    setRemoving(false);
    void send(() => fetchAdmin<{ lead: CorporateLead }>(path, { method: 'DELETE' }).then((r) => r.lead), `${label} removed`);
  }

  return (
    <>
      <FormDrawer
        open
        title={contact ? `Edit ${label}` : 'Add a contact'}
        subtitle={contact ? lead.company : `Someone else at ${lead.company}. Fill in whatever you have.`}
        dirty={JSON.stringify(form) !== JSON.stringify(start) || (main !== null && main !== (contact?.is_main ?? false))}
        saving={saving}
        errorMessage={error}
        saveLabel={contact ? 'Save' : 'Add contact'}
        onCancel={onClose}
        onSave={save}
        extraFooter={contact && <Button type="button" variant="destructive" disabled={saving} onClick={() => setRemoving(true)}>Remove</Button>}
      >
        <ContactFields
          value={{ ...form, is_main: isMain }}
          onChange={({ is_main, ...change }) => {
            if (is_main !== undefined) setMain(is_main);
            setForm((f) => ({ ...f, ...change }));
          }}
          mainFixed={mainFixed}
        />
      </FormDrawer>
      <ConfirmDialog
        open={removing}
        destructive
        title={`Remove ${label}?`}
        description={`Their details are deleted from ${lead.company}. What was logged with them stays in the history.${next ? ` ${contactLabel(next)} becomes the main contact.` : ''}`}
        confirmLabel="Remove contact"
        cancelLabel="Keep"
        onConfirm={remove}
        onCancel={() => setRemoving(false)}
      />
    </>
  );
}
