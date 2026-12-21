import { useEffect, useMemo, useState } from 'react';
import { useLocation, useNavigate, useParams } from 'react-router-dom';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Button } from '@/components/ui/button';
import { Textarea } from '@/components/ui/textarea';
import { Switch } from '@/components/ui/switch';
import { Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { FormDrawer } from '@/components/FormDrawer';
import { fetchAdmin, showApiError } from '@/lib/api';
import { validateUser, type ValidationErrors } from '@/lib/validation';
import { toast } from 'sonner';
import type { User, GuildMember, UserCreditEntry } from '@/lib/types';

const REASON_LABEL: Record<UserCreditEntry['reason'], string> = {
  cancellation: 'Cancellation credit',
  cancellation_reversal: 'Cancellation reversed',
  partial_cancellation: 'Partial seat cancellation credit',
  registration_use: 'Used on a booking',
  guild_use: 'Used on a Guild plan',
  admin_adjustment: 'Admin adjustment',
  payment_expired_release: 'Unpaid hold expired (credits released)',
  guild_cancellation: 'Guild cancellation credit',
  guild_cancellation_reversal: 'Guild cancellation reversed',
};

interface Props {
  embedded?: boolean;
  userId?: string;
  onCloseEmbedded?: () => void;
  onSaved?: () => void;
}

export default function UserDrawer({ embedded = false, userId: propUserId, onCloseEmbedded, onSaved }: Props = {}) {
  const navigate = useNavigate();
  const location = useLocation();
  const params = useParams();
  const isGuildContext = !embedded && (location.pathname.startsWith('/guild/') || location.pathname.startsWith('/people/guild/'));
  const guildMemberId = isGuildContext ? params.id : undefined;
  const directUserId = embedded ? propUserId : (!isGuildContext ? params.id : undefined);

  const [user, setUser] = useState<User | null>(null);
  const [initial, setInitial] = useState<User | null>(null);
  const [creditBalance, setCreditBalance] = useState(0);
  const [credits, setCredits] = useState<UserCreditEntry[]>([]);
  const [saving, setSaving] = useState(false);
  const [showErrors, setShowErrors] = useState(false);
  const [serverError, setServerError] = useState<string | null>(null);

  const [adjustOpen, setAdjustOpen] = useState(false);
  const [adjustAmount, setAdjustAmount] = useState('');
  const [adjustNote, setAdjustNote] = useState('');
  const [adjustSaving, setAdjustSaving] = useState(false);

  const [hostNotes, setHostNotes] = useState('');
  const [hostSaving, setHostSaving] = useState(false);
  const [removeHostOpen, setRemoveHostOpen] = useState(false);

  function loadUser(userId: string) {
    fetchAdmin<{ user: User; credit_balance: number; credits: UserCreditEntry[] }>(`/api/admin/users/${userId}`)
      .then((r) => {
        setUser(r.user);
        setInitial(r.user);
        setCreditBalance(r.credit_balance);
        setCredits(r.credits);
        setHostNotes(r.user.community_host_notes || '');
      })
      .catch(showApiError);
  }

  useEffect(() => {
    if (directUserId) {
      loadUser(directUserId);
    } else if (guildMemberId) {
      fetchAdmin<{ member: GuildMember }>(`/api/admin/guild-members/${guildMemberId}`)
        .then(({ member }) => loadUser(member.user_id))
        .catch(showApiError);
    }
  }, [guildMemberId, directUserId]);

  const errors: ValidationErrors = useMemo(() => {
    if (!user) return {};
    return validateUser({ name: user.name, phone: user.phone, email: user.email });
  }, [user]);
  const errorCount = Object.keys(errors).length;
  const dirty = useMemo(() => JSON.stringify(user) !== JSON.stringify(initial), [user, initial]);

  function close() {
    if (embedded && onCloseEmbedded) {
      onCloseEmbedded();
      return;
    }
    if (isGuildContext) navigate(`/people/guild/${guildMemberId}`);
    else if (directUserId) navigate(`/people/${directUserId}`);
    else navigate('/people/everyone');
  }

  async function save() {
    if (!user) return;
    setShowErrors(true);
    if (errorCount > 0) {
      const first = Object.keys(errors)[0];
      const el = document.getElementById(`field-${first}`);
      el?.scrollIntoView({ block: 'center', behavior: 'smooth' });
      el?.focus();
      return;
    }
    setSaving(true);
    setServerError(null);
    try {
      await fetchAdmin(`/api/admin/users/${user.id}`, {
        method: 'PATCH',
        body: JSON.stringify({
          name: user.name || '',
          phone: user.phone,
          email: user.email,
          notes: user.notes ?? null,
        }),
      });
      toast.success('Details updated');
      onSaved?.();
      close();
    } catch (err) {
      setServerError(err instanceof Error ? err.message : 'Something went wrong.');
    } finally {
      setSaving(false);
    }
  }

  async function submitAdjust() {
    if (!user) return;
    const amt = Number(adjustAmount);
    if (!Number.isInteger(amt) || amt === 0) {
      toast.error('Enter a non-zero whole number');
      return;
    }
    if (!adjustNote.trim()) {
      toast.error('Add a note');
      return;
    }
    setAdjustSaving(true);
    try {
      await fetchAdmin(`/api/admin/users/${user.id}/credits`, {
        method: 'POST',
        body: JSON.stringify({ amount: amt, note: adjustNote.trim() }),
      });
      toast.success('Store credit adjusted');
      setAdjustOpen(false);
      setAdjustAmount('');
      setAdjustNote('');
      loadUser(user.id);
      onSaved?.();
    } catch (err) {
      showApiError(err);
    } finally {
      setAdjustSaving(false);
    }
  }

  async function setCommunityHost(next: boolean) {
    if (!user) return;
    setHostSaving(true);
    try {
      const r = await fetchAdmin<{ is_community_host: boolean; active_tier: string | null; active_label?: string | null }>(
        `/api/admin/users/${user.id}/community-host`,
        { method: 'POST', body: JSON.stringify({ is_community_host: next, notes: hostNotes.trim() || null }) },
      );
      toast.success(
        next
          ? 'Added as a community host — free host perk granted'
          : 'Removed from community hosts',
      );
      setRemoveHostOpen(false);
      const paidPlan = r.active_label
        ? (r.active_label !== 'Community host perk' ? r.active_label : null)
        : (r.active_tier && r.active_tier !== 'initiate' ? r.active_tier : null);
      if (next && paidPlan) {
        toast.info(`They keep their paid ${paidPlan} membership — the host perk applies once it lapses.`);
      }
      loadUser(user.id);
      onSaved?.();
    } catch (err) {
      showApiError(err);
    } finally {
      setHostSaving(false);
    }
  }

  function set<K extends keyof User>(k: K, v: User[K]) {
    setUser((x) => x ? { ...x, [k]: v } : x);
  }

  function field(key: string, label: string, control: React.ReactNode) {
    const err = showErrors ? errors[key] : undefined;
    return (
      <div id={`field-${key}`} className="space-y-1.5">
        <Label className={err ? 'text-[#991B1B]' : undefined}>{label}</Label>
        {control}
        {err && <div className="text-xs text-[#991B1B] mt-1">{err}</div>}
      </div>
    );
  }

  return (
    <FormDrawer
      open
      title="Edit person"
      subtitle={user?.name || user?.phone}
      dirty={dirty}
      saving={saving}
      onCancel={close}
      onSave={save}
      errorCount={showErrors ? errorCount : 0}
      errorMessage={serverError}
    >
      {!user ? <p className="text-sm text-[#5E574C]">Loading…</p> : (
        <div className="space-y-6">
          <div className="space-y-3">
            {field('name', 'Name', (
              <Input value={user.name || ''} onChange={(e) => set('name', e.target.value)} />
            ))}
            {field('phone', 'Phone', (
              <Input value={user.phone} onChange={(e) => set('phone', e.target.value)} />
            ))}
            {field('email', 'Email', (
              <Input value={user.email || ''} onChange={(e) => set('email', e.target.value || null)} />
            ))}
            {field('notes', 'Notes (admins only)', (
              <Textarea
                value={user.notes || ''}
                onChange={(e) => set('notes', e.target.value || null)}
                rows={3}
                maxLength={1000}
                placeholder="e.g. Brings friends who are new. Prefers lighter games."
              />
            ))}
          </div>

          <div className="border-t border-[#E5DACB] pt-4 space-y-3">
            <div className="flex items-start justify-between gap-4">
              <div>
                <div className="text-sm font-semibold text-[#1A1A1A]">Community host</div>
                <div className="text-xs text-[#5E574C] mt-0.5">
                  Hosts run sessions and keep the free host perk for good (20% off events, 10% off REPLAY).
                </div>
              </div>
              <Switch
                checked={!!user.is_community_host}
                disabled={hostSaving}
                aria-label="Community host"
                onCheckedChange={(checked) => {
                  if (checked) setCommunityHost(true);
                  else setRemoveHostOpen(true);
                }}
              />
            </div>

            {user.is_community_host && (
              <div className="space-y-2 rounded-2xl border border-[#E5DACB] bg-[#F5EFE5]/60 p-3.5">
                <div className="text-xs text-[#5E574C]">
                  Host since {user.community_host_since
                    ? new Date(user.community_host_since).toLocaleDateString('en-IN', { day: 'numeric', month: 'short', year: 'numeric' })
                    : 'today'}
                </div>
                <Label>Host notes (optional)</Label>
                <Textarea
                  value={hostNotes}
                  onChange={(e) => setHostNotes(e.target.value)}
                  maxLength={500}
                  placeholder="What do they usually host?"
                />
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  disabled={hostSaving || hostNotes === (user.community_host_notes || '')}
                  onClick={() => setCommunityHost(true)}
                >
                  {hostSaving ? 'Saving…' : 'Save host notes'}
                </Button>
              </div>
            )}
          </div>

          <div className="border-t border-[#E5DACB] pt-4 space-y-3">
            <div className="flex items-center justify-between">
              <div>
                <div className="text-xs text-[#5E574C]">Store credit</div>
                <div className="sg text-2xl font-bold text-[#1A1A1A]">₹{creditBalance.toLocaleString('en-IN')}</div>
              </div>
              <Button type="button" variant="outline" size="sm" onClick={() => setAdjustOpen((v) => !v)}>
                {adjustOpen ? 'Cancel' : 'Adjust credit'}
              </Button>
            </div>

            {adjustOpen && (
              <div className="space-y-2.5 rounded-2xl border border-[#E5DACB] bg-white p-3.5">
                <div className="space-y-1">
                  <Label>Amount (whole rupees; negative deducts)</Label>
                  <Input
                    type="number"
                    value={adjustAmount}
                    onChange={(e) => setAdjustAmount(e.target.value)}
                    placeholder="e.g. 200 or -100"
                  />
                </div>
                <div className="space-y-1">
                  <Label>Note</Label>
                  <Textarea value={adjustNote} onChange={(e) => setAdjustNote(e.target.value)} maxLength={500} />
                </div>
                <Button type="button" size="sm" onClick={submitAdjust} disabled={adjustSaving}>
                  {adjustSaving ? 'Saving…' : 'Save adjustment'}
                </Button>
              </div>
            )}

            <div className="space-y-1">
              <div className="fr-lbl">Credit history</div>
              {credits.length === 0 ? (
                <div className="text-sm text-[#5E574C]">No credit activity yet.</div>
              ) : (
                <ul className="text-sm divide-y divide-[#EDE4D8] rounded-2xl border border-[#E5DACB] bg-white px-3.5">
                  {credits.map((c) => (
                    <li key={c.id} className="py-2.5 flex justify-between gap-4">
                      <div>
                        <div className={c.amount >= 0 ? 'font-semibold text-[#166534]' : 'font-semibold text-[#991B1B]'}>
                          {c.amount >= 0 ? '+' : '−'}₹{Math.abs(c.amount).toLocaleString('en-IN')}
                        </div>
                        <div className="text-xs text-[#5E574C]">
                          {REASON_LABEL[c.reason]}
                          {c.note ? ` · ${c.note}` : ''}
                          {c.created_by ? ` · ${c.created_by}` : ''}
                        </div>
                      </div>
                      <div className="text-xs text-[#5E574C] whitespace-nowrap">
                        {new Date(c.created_at).toLocaleDateString('en-IN', { day: 'numeric', month: 'short' })}
                      </div>
                    </li>
                  ))}
                </ul>
              )}
            </div>
          </div>
        </div>
      )}

      <Dialog open={removeHostOpen} onOpenChange={(o) => { if (!o) setRemoveHostOpen(false); }}>
        <DialogContent className="bg-[#FFF8F0] border-[#E5DACB]">
          <DialogHeader>
            <DialogTitle className="sg">Remove {user?.name || 'this person'} from community hosts?</DialogTitle>
          </DialogHeader>
          <div className="text-sm text-[#5E574C] space-y-2">
            <p>Their free host perk will be cancelled, so they lose its event discount unless they buy a membership.</p>
            <p>Anything they paid for stays untouched, and past host registrations aren&apos;t changed.</p>
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={() => setRemoveHostOpen(false)} disabled={hostSaving}>
              Keep as host
            </Button>
            <Button variant="destructive" onClick={() => setCommunityHost(false)} disabled={hostSaving}>
              {hostSaving ? 'Removing…' : 'Remove host'}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </FormDrawer>
  );
}
