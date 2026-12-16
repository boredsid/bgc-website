import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { Trash2 } from 'lucide-react';
import { fetchAdmin, ApiError, showApiError } from '@/lib/api';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Textarea } from '@/components/ui/textarea';
import { FormDrawer } from '@/components/FormDrawer';
import { FilterPills, InitialsAvatar, PageHeader, StatusChip } from '@/components/fr';
import { formatPhoneDisplay } from '@/lib/whatsapp';
import { toast } from 'sonner';

interface PromoUser {
  id: string;
  name: string | null;
  phone: string;
  email: string | null;
}

interface Giveaway {
  id: string;
  user_id: string;
  remaining_uses: number;
  max_event_price: number;
  expires_at: string | null;
  notes: string | null;
  created_by: string | null;
  created_at: string;
  user: PromoUser | null;
}

type GiveawayFilter = 'all' | 'unused' | 'used' | 'expired';

function cleanPhone(raw: string): string {
  return raw.replace(/[\s\-()]/g, '').replace(/^\+?91/, '');
}

function giveawayStatus(g: Giveaway, today: string): 'unused' | 'used' | 'expired' {
  if (g.remaining_uses <= 0) return 'used';
  if (g.expires_at && g.expires_at < today) return 'expired';
  return 'unused';
}

function shortDate(ymd?: string | null): string {
  if (!ymd) return '';
  const d = new Date(`${ymd.slice(0, 10)}T00:00:00+05:30`);
  if (Number.isNaN(d.getTime())) return ymd;
  return d.toLocaleDateString('en-IN', { day: 'numeric', month: 'short', timeZone: 'Asia/Kolkata' });
}

export default function Giveaways() {
  const [searchParams, setSearchParams] = useSearchParams();
  const [giveaways, setGiveaways] = useState<Giveaway[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [filter, setFilter] = useState<GiveawayFilter>('all');

  const [grantOpen, setGrantOpen] = useState(() => searchParams.get('new') === '1');
  const [phoneQuery, setPhoneQuery] = useState(() => searchParams.get('phone') || '');
  const [matchedUser, setMatchedUser] = useState<PromoUser | null>(null);
  const [lookupChecked, setLookupChecked] = useState(false);
  const [lookingUp, setLookingUp] = useState(false);
  const [newName, setNewName] = useState('');
  const [newEmail, setNewEmail] = useState('');
  const [remainingUses, setRemainingUses] = useState('1');
  const [maxEventPrice, setMaxEventPrice] = useState('500');
  const [expiresAt, setExpiresAt] = useState('');
  const [notes, setNotes] = useState('');
  const [saving, setSaving] = useState(false);
  const [formError, setFormError] = useState<string | null>(null);
  const autoLookedUp = useRef(false);

  const cleanedPhone = cleanPhone(phoneQuery);
  const phoneValid = /^\d{10}$/.test(cleanedPhone);

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const data = await fetchAdmin<{ promos: Giveaway[] }>('/api/admin/promos?include_inactive=1');
      setGiveaways(data.promos ?? []);
    } catch (e) {
      setError(e instanceof ApiError ? e.message : 'Failed to load giveaways');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => { load(); }, [load]);

  const lookupPhone = useCallback(async (raw: string) => {
    const digits = cleanPhone(raw);
    if (!/^\d{10}$/.test(digits)) return;
    setLookingUp(true);
    try {
      const data = await fetchAdmin<{ users: PromoUser[] }>(`/api/admin/users?q=${digits}`);
      const match = data.users.find((u) => cleanPhone(u.phone) === digits) || null;
      setMatchedUser(match);
      setLookupChecked(true);
    } catch (e) {
      showApiError(e);
    } finally {
      setLookingUp(false);
    }
  }, []);

  useEffect(() => {
    if (grantOpen && phoneValid && !autoLookedUp.current) {
      autoLookedUp.current = true;
      lookupPhone(phoneQuery);
    }
  }, [grantOpen, phoneValid, phoneQuery, lookupPhone]);

  function resetGrantForm() {
    setPhoneQuery('');
    setMatchedUser(null);
    setLookupChecked(false);
    setNewName('');
    setNewEmail('');
    setRemainingUses('1');
    setMaxEventPrice('500');
    setExpiresAt('');
    setNotes('');
    setFormError(null);
    autoLookedUp.current = false;
  }

  function closeGrant() {
    setGrantOpen(false);
    resetGrantForm();
    if (searchParams.has('new') || searchParams.has('phone')) {
      setSearchParams({});
    }
  }

  async function grant() {
    if (!phoneValid) {
      setFormError('Enter a valid 10-digit mobile number.');
      return;
    }
    if (!lookupChecked) {
      await lookupPhone(phoneQuery);
      return;
    }
    if (!matchedUser && !newName.trim()) {
      setFormError('Enter a name for this new person.');
      return;
    }
    const uses = parseInt(remainingUses, 10);
    const cap = parseInt(maxEventPrice, 10);
    if (!Number.isInteger(uses) || uses < 1) {
      setFormError('Free spots must be at least 1.');
      return;
    }
    if (!Number.isInteger(cap) || cap < 0) {
      setFormError('Max ticket price must be 0 or higher.');
      return;
    }
    setSaving(true);
    setFormError(null);
    try {
      await fetchAdmin('/api/admin/promos', {
        method: 'POST',
        body: JSON.stringify({
          phone: cleanedPhone,
          name: matchedUser ? undefined : newName.trim(),
          email: matchedUser ? undefined : (newEmail.trim() || undefined),
          remaining_uses: uses,
          max_event_price: cap,
          expires_at: expiresAt || null,
          notes: notes.trim() || null,
        }),
      });
      toast.success(`Free spot given to ${matchedUser?.name || newName.trim() || cleanedPhone}`);
      closeGrant();
      load();
    } catch (e) {
      setFormError(e instanceof Error ? e.message : 'Could not grant free spot.');
    } finally {
      setSaving(false);
    }
  }

  async function revoke(g: Giveaway) {
    if (!confirm(`Remove free spot for ${g.user?.name || g.user?.phone}?`)) return;
    try {
      await fetchAdmin(`/api/admin/promos/${g.id}`, { method: 'DELETE' });
      toast.success('Free spot removed');
      load();
    } catch (e) {
      showApiError(e);
    }
  }

  const today = new Date().toISOString().slice(0, 10);

  const counts = useMemo(() => {
    let unused = 0;
    let used = 0;
    let expired = 0;
    for (const g of giveaways) {
      const st = giveawayStatus(g, today);
      if (st === 'unused') unused += 1;
      else if (st === 'used') used += 1;
      else expired += 1;
    }
    return { all: giveaways.length, unused, used, expired };
  }, [giveaways, today]);

  const visible = useMemo(() => {
    if (filter === 'all') return giveaways;
    return giveaways.filter((g) => giveawayStatus(g, today) === filter);
  }, [giveaways, filter, today]);

  const filterItems = [
    { value: 'all', label: 'All', count: counts.all },
    { value: 'unused', label: 'Unused', count: counts.unused },
    { value: 'used', label: 'Used', count: counts.used },
    { value: 'expired', label: 'Expired', count: counts.expired },
  ];

  return (
    <div className="space-y-5 max-w-4xl">
      <PageHeader
        section="People"
        backTo="/people"
        backLabel="People"
        title="Giveaways"
        subtitle="A free spot makes their next booking free. It is used before Guild discounts and store credit."
        actions={
          <Button onClick={() => setGrantOpen(true)}>Give a spot</Button>
        }
      />

      <FilterPills
        items={filterItems}
        value={filter}
        onChange={(v) => setFilter(v as GiveawayFilter)}
      />

      {loading && <div className="fr-card p-6 text-sm text-[#5E574C]">Loading giveaways…</div>}
      {error && <div className="fr-card p-4 text-sm text-[#991B1B]">{error}</div>}

      {!loading && visible.length === 0 && (
        <div className="fr-card p-8 text-center space-y-1">
          <div className="font-semibold text-[#1A1A1A]">No giveaways in this tab</div>
          <p className="text-sm text-[#5E574C]">Tap &ldquo;Give a spot&rdquo; to grant someone a free booking.</p>
        </div>
      )}

      {!loading && visible.length > 0 && (
        <div className="fr-card overflow-hidden">
          {visible.map((g) => {
            const status = giveawayStatus(g, today);
            const parts: string[] = [];
            if (g.notes) parts.push(g.notes);
            if (g.max_event_price > 0) parts.push(`events up to ₹${g.max_event_price.toLocaleString('en-IN')}`);
            else parts.push('any event');
            if (g.expires_at) {
              parts.push(status === 'expired' ? `expired ${shortDate(g.expires_at)}` : `ends ${shortDate(g.expires_at)}`);
            }
            if (status === 'unused' && g.remaining_uses > 1) {
              parts.push(`${g.remaining_uses} spots left`);
            }

            return (
              <div key={g.id} className="fr-row justify-between">
                <div className="min-w-0 flex-1">
                  {g.user ? (
                    <Link
                      to={`/people/${g.user.id}`}
                      className="font-semibold text-[16px] text-[#1A1A1A] hover:underline block truncate"
                    >
                      {g.user.name || formatPhoneDisplay(g.user.phone)}
                    </Link>
                  ) : (
                    <div className="font-semibold text-[16px] text-[#1A1A1A]">Unknown person</div>
                  )}
                  <div className="text-sm text-[#5E574C] truncate">{parts.join(' · ')}</div>
                </div>
                <div className="flex items-center gap-2 shrink-0">
                  <StatusChip
                    tone={status === 'unused' ? 'confirmed' : status === 'used' ? 'neutral' : 'draft'}
                  >
                    {status === 'unused' ? 'Unused' : status === 'used' ? 'Used' : 'Expired'}
                  </StatusChip>
                  <Button
                    variant="ghost"
                    size="icon"
                    aria-label="Delete giveaway"
                    onClick={() => revoke(g)}
                    className="text-[#5E574C] hover:text-[#991B1B]"
                  >
                    <Trash2 className="w-4 h-4" />
                  </Button>
                </div>
              </div>
            );
          })}
        </div>
      )}

      <FormDrawer
        open={grantOpen}
        title="Give a free spot"
        subtitle="Used automatically on their next booking before Guild and credit"
        dirty={!!(phoneQuery || notes)}
        saving={saving}
        saveLabel="Give a spot"
        onCancel={closeGrant}
        onSave={grant}
        errorMessage={formError}
      >
        <div className="space-y-4">
          <div className="space-y-1.5">
            <Label htmlFor="giveaway-phone">Phone number</Label>
            <div className="flex gap-2">
              <Input
                id="giveaway-phone"
                value={phoneQuery}
                onChange={(e) => {
                  setPhoneQuery(e.target.value);
                  setLookupChecked(false);
                  setMatchedUser(null);
                }}
                onBlur={() => { if (phoneValid && !lookupChecked) lookupPhone(phoneQuery); }}
                placeholder="10-digit mobile number"
                inputMode="numeric"
                className="h-11"
              />
              <Button
                type="button"
                variant="outline"
                onClick={() => lookupPhone(phoneQuery)}
                disabled={lookingUp || !phoneValid}
              >
                {lookingUp ? 'Finding…' : 'Find'}
              </Button>
            </div>
          </div>

          {lookupChecked && matchedUser && (
            <div className="fr-card-teal p-3.5 flex items-center gap-3">
              <InitialsAvatar name={matchedUser.name || matchedUser.phone} tone="teal" size="md" />
              <div className="min-w-0">
                <div className="font-semibold text-[#1A1A1A] truncate">
                  {matchedUser.name || formatPhoneDisplay(matchedUser.phone)}
                </div>
                <div className="text-xs text-[#2D6E64]">{formatPhoneDisplay(matchedUser.phone)}</div>
              </div>
            </div>
          )}

          {lookupChecked && !matchedUser && phoneValid && (
            <div className="rounded-2xl border border-[#E5DACB] bg-white p-3.5 space-y-3">
              <div className="text-xs text-[#5E574C]">
                New to BGC — add their name so the free spot links automatically when they book.
              </div>
              <div className="space-y-1">
                <Label>Name</Label>
                <Input value={newName} onChange={(e) => setNewName(e.target.value)} placeholder="Recipient's name" />
              </div>
              <div className="space-y-1">
                <Label>Email (optional)</Label>
                <Input type="email" value={newEmail} onChange={(e) => setNewEmail(e.target.value)} placeholder="name@example.com" />
              </div>
            </div>
          )}

          <div className="grid grid-cols-2 gap-3">
            <div className="space-y-1.5">
              <Label>Free spots</Label>
              <Input type="number" value={remainingUses} onChange={(e) => setRemainingUses(e.target.value)} min="1" />
            </div>
            <div className="space-y-1.5">
              <Label>Max ticket price (₹)</Label>
              <Input type="number" value={maxEventPrice} onChange={(e) => setMaxEventPrice(e.target.value)} min="0" />
            </div>
          </div>

          <div className="space-y-1.5">
            <Label>Ends on (optional)</Label>
            <Input type="date" value={expiresAt} onChange={(e) => setExpiresAt(e.target.value)} />
          </div>

          <div className="space-y-1.5">
            <Label>Why (optional)</Label>
            <Textarea
              value={notes}
              onChange={(e) => setNotes(e.target.value)}
              placeholder="e.g. Instagram giveaway winner"
              maxLength={500}
              rows={3}
            />
          </div>
        </div>
      </FormDrawer>
    </div>
  );
}
