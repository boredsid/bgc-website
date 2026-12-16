import { useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Textarea } from '@/components/ui/textarea';
import { Button } from '@/components/ui/button';
import { FormDrawer } from '@/components/FormDrawer';
import { ApiError, fetchAdmin } from '@/lib/api';
import { parsePhone } from '@/lib/validation';
import { toast } from 'sonner';
import type { User } from '@/lib/types';

interface Props {
  open: boolean;
  onClose: () => void;
  onCreated?: (user: User) => void;
}

export function AddPersonDrawer({ open, onClose, onCreated }: Props) {
  const navigate = useNavigate();
  const [name, setName] = useState('');
  const [phone, setPhone] = useState('');
  const [email, setEmail] = useState('');
  const [notes, setNotes] = useState('');
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [existingId, setExistingId] = useState<string | null>(null);

  function reset() {
    setName('');
    setPhone('');
    setEmail('');
    setNotes('');
    setError(null);
    setExistingId(null);
  }

  function handleClose() {
    reset();
    onClose();
  }

  async function save() {
    const digits = parsePhone(phone);
    if (!name.trim()) {
      setError('Enter their name.');
      return;
    }
    if (digits.length !== 10) {
      setError('Enter a 10-digit mobile number.');
      return;
    }
    setSaving(true);
    setError(null);
    setExistingId(null);
    try {
      const res = await fetchAdmin<{ user: User }>('/api/admin/users', {
        method: 'POST',
        body: JSON.stringify({
          name: name.trim(),
          phone: digits,
          email: email.trim() || null,
          notes: notes.trim() || null,
        }),
      });
      toast.success(`${res.user.name || digits} added`);
      onCreated?.(res.user);
      handleClose();
      navigate(`/people/${res.user.id}`);
    } catch (err) {
      if (err instanceof ApiError && err.status === 409) {
        const data = err.data as { existing_user_id?: string } | null;
        setExistingId(data?.existing_user_id ?? null);
        setError('A person with this phone number already exists.');
      } else {
        setError(err instanceof Error ? err.message : 'Could not add person.');
      }
    } finally {
      setSaving(false);
    }
  }

  const dirty = !!(name || phone || email || notes);

  return (
    <FormDrawer
      open={open}
      title="Add person"
      subtitle="Creates a profile in People so you can book them in, add notes, or sell a plan"
      dirty={dirty}
      saving={saving}
      saveLabel="Add person"
      onCancel={handleClose}
      onSave={save}
      errorMessage={error}
    >
      <div className="space-y-4">
        {existingId && (
          <div className="fr-card-needs p-3.5 flex items-center justify-between gap-3">
            <span className="text-sm text-[#1A1A1A]">We already have this phone number on file.</span>
            <Button
              type="button"
              size="sm"
              variant="outline"
              onClick={() => {
                handleClose();
                navigate(`/people/${existingId}`);
              }}
            >
              Open profile
            </Button>
          </div>
        )}
        <div className="space-y-1.5">
          <Label htmlFor="add-person-name">Name</Label>
          <Input
            id="add-person-name"
            value={name}
            onChange={(e) => setName(e.target.value)}
            placeholder="Full name"
            className="h-11"
          />
        </div>
        <div className="space-y-1.5">
          <Label htmlFor="add-person-phone">Phone number</Label>
          <Input
            id="add-person-phone"
            type="tel"
            value={phone}
            onChange={(e) => setPhone(e.target.value)}
            placeholder="10-digit mobile number"
            className="h-11"
          />
        </div>
        <div className="space-y-1.5">
          <Label htmlFor="add-person-email">Email (optional)</Label>
          <Input
            id="add-person-email"
            type="email"
            value={email}
            onChange={(e) => setEmail(e.target.value)}
            placeholder="name@example.com"
            className="h-11"
          />
        </div>
        <div className="space-y-1.5">
          <Label htmlFor="add-person-notes">Notes (optional, admins only)</Label>
          <Textarea
            id="add-person-notes"
            value={notes}
            onChange={(e) => setNotes(e.target.value)}
            placeholder="e.g. Prefers lighter games, brings friends who are new"
            maxLength={1000}
            rows={3}
          />
        </div>
      </div>
    </FormDrawer>
  );
}
