import { useCallback, useEffect, useMemo, useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import { ChevronLeft, ChevronRight, MessageCircle, Phone, Pencil } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Textarea } from '@/components/ui/textarea';
import { Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { DateStub, InitialsAvatar, StatusChip } from '@/components/fr';
import UserDrawer from './UserDrawer';
import { ApiError, fetchAdmin, showApiError } from '@/lib/api';
import { useRevalidate } from '@/lib/revalidate';
import { formatPhoneDisplay, telHref, whatsappDirectUrl } from '@/lib/whatsapp';
import { formatEventDateLabel } from '@/lib/eventDate';
import { toast } from 'sonner';
import { eventPlace } from '@/lib/onlineEvent';
import type { UserDetail } from '@/lib/types';

function monthYear(iso?: string | null): string {
  if (!iso) return '';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '';
  return d.toLocaleDateString('en-IN', { month: 'short', year: 'numeric', timeZone: 'Asia/Kolkata' });
}

function shortDate(iso?: string | null): string {
  if (!iso) return '—';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '—';
  return d.toLocaleDateString('en-IN', { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'Asia/Kolkata' });
}

export default function PersonDetail() {
  const { id } = useParams<{ id: string }>();
  const navigate = useNavigate();

  const [detail, setDetail] = useState<UserDetail | null>(null);
  const [loading, setLoading] = useState(true);
  const [notFound, setNotFound] = useState(false);

  const [editDrawerOpen, setEditDrawerOpen] = useState(false);
  const [showAllBookings, setShowAllBookings] = useState(false);

  // Inline note editing
  const [editingNote, setEditingNote] = useState(false);
  const [noteDraft, setNoteDraft] = useState('');
  const [savingNote, setSavingNote] = useState(false);

  // Store credit adjustment dialog
  const [adjustOpen, setAdjustOpen] = useState(false);
  const [adjustAmount, setAdjustAmount] = useState('');
  const [adjustNote, setAdjustNote] = useState('');
  const [adjustSaving, setAdjustSaving] = useState(false);

  // Community host toggle
  const [hostSaving, setHostSaving] = useState(false);
  const [removeHostOpen, setRemoveHostOpen] = useState(false);

  const load = useCallback(async () => {
    if (!id) return;
    try {
      const r = await fetchAdmin<UserDetail>(`/api/admin/users/${id}`);
      setDetail(r);
      setNoteDraft(r.user.notes || '');
      setNotFound(false);
    } catch (err) {
      if (err instanceof ApiError && err.status === 404) setNotFound(true);
      else showApiError(err);
    } finally {
      setLoading(false);
    }
  }, [id]);

  useEffect(() => {
    setLoading(true);
    load();
  }, [load]);

  useRevalidate(load);

  const registrations = useMemo(() => detail?.registrations ?? [], [detail]);
  const memberships = useMemo(() => detail?.guild_memberships ?? [], [detail]);
  const promos = useMemo(() => detail?.promos ?? [], [detail]);

  const activePaidMembership = useMemo(() => {
    const today = new Date().toISOString().slice(0, 10);
    return (
      memberships.find((m) => m.status === 'paid' && !m.never_expires && m.expires_at >= today)
      ?? memberships.find((m) => m.status === 'paid' && m.never_expires)
      ?? null
    );
  }, [memberships]);

  const nextBooking = useMemo(() => {
    const now = Date.now();
    return (
      registrations
        .filter((r) => r.payment_status !== 'cancelled' && r.events && Date.parse(r.events.ends_at || r.events.date) >= now)
        .sort((a, b) => Date.parse(a.events?.date || '') - Date.parse(b.events?.date || ''))[0] ?? null
    );
  }, [registrations]);

  const unusedPromos = useMemo(() => {
    const today = new Date().toISOString().slice(0, 10);
    return promos.filter((p) => p.remaining_uses > 0 && (!p.expires_at || p.expires_at >= today));
  }, [promos]);

  const lastCreditUse = useMemo(() => {
    return (detail?.credits ?? [])[0] ?? null;
  }, [detail]);

  async function saveNote() {
    if (!detail) return;
    setSavingNote(true);
    try {
      await fetchAdmin(`/api/admin/users/${detail.user.id}`, {
        method: 'PATCH',
        body: JSON.stringify({ notes: noteDraft.trim() || null }),
      });
      toast.success('Notes saved');
      setEditingNote(false);
      load();
    } catch (e) {
      showApiError(e);
    } finally {
      setSavingNote(false);
    }
  }

  async function submitCreditAdjust() {
    if (!detail) return;
    const amt = Number(adjustAmount);
    if (!Number.isInteger(amt) || amt === 0) {
      toast.error('Enter a whole rupee amount (negative deducts)');
      return;
    }
    if (!adjustNote.trim()) {
      toast.error('Add a short reason');
      return;
    }
    setAdjustSaving(true);
    try {
      await fetchAdmin(`/api/admin/users/${detail.user.id}/credits`, {
        method: 'POST',
        body: JSON.stringify({ amount: amt, note: adjustNote.trim() }),
      });
      toast.success('Store credit updated');
      setAdjustOpen(false);
      setAdjustAmount('');
      setAdjustNote('');
      load();
    } catch (e) {
      showApiError(e);
    } finally {
      setAdjustSaving(false);
    }
  }

  async function toggleCommunityHost(next: boolean) {
    if (!detail) return;
    setHostSaving(true);
    try {
      await fetchAdmin(`/api/admin/users/${detail.user.id}/community-host`, {
        method: 'POST',
        body: JSON.stringify({ is_community_host: next, notes: detail.user.community_host_notes || null }),
      });
      toast.success(next ? 'Added as a community host' : 'Removed from community hosts');
      setRemoveHostOpen(false);
      load();
    } catch (e) {
      showApiError(e);
    } finally {
      setHostSaving(false);
    }
  }

  if (loading) {
    return <div className="fr-card p-6 text-sm text-[#5E574C]">Loading profile…</div>;
  }

  if (notFound || !detail) {
    return (
      <div className="fr-card p-8 text-center space-y-3">
        <div className="sg text-xl font-bold text-[#1A1A1A]">Person not found</div>
        <Button variant="outline" onClick={() => navigate('/people/everyone')}>
          Back to Everyone
        </Button>
      </div>
    );
  }

  const { user, credit_balance } = detail;
  const waHref = whatsappDirectUrl(user.phone);
  const phoneHref = telHref(user.phone);
  const visibleBookings = showAllBookings ? registrations : registrations.slice(0, 4);
  const firstBooking = registrations.length > 0 ? registrations[registrations.length - 1] : null;
  const activePlanName = activePaidMembership
    ? activePaidMembership.never_expires
      ? 'Host perk'
      : activePaidMembership.plan?.name
        || activePaidMembership.plan?.label
        || (activePaidMembership.tier.charAt(0).toUpperCase() + activePaidMembership.tier.slice(1))
    : null;

  return (
    <div className="space-y-6 pb-6 max-w-4xl">
      {/* Top nav */}
      <div className="flex items-center justify-between gap-3">
        <Link
          to="/people/everyone"
          className="inline-flex items-center gap-1 text-sm font-semibold text-[#5E574C] hover:text-[#1A1A1A]"
        >
          <ChevronLeft className="w-4 h-4" />
          People
        </Link>
        <Button variant="outline" size="sm" onClick={() => setEditDrawerOpen(true)}>
          <Pencil className="w-3.5 h-3.5 mr-1.5" />
          Edit details
        </Button>
      </div>

      {/* Hero header */}
      <div className="flex items-start gap-4">
        <InitialsAvatar name={user.name || user.phone} tone="teal" size="xl" />
        <div className="min-w-0 flex-1 space-y-1.5">
          <h1 className="sg text-[28px] lg:text-[32px] font-bold tracking-tight text-[#1A1A1A] leading-tight">
            {user.name || formatPhoneDisplay(user.phone)}
          </h1>
          <p className="text-sm text-[#5E574C]">
            {formatPhoneDisplay(user.phone)}
            {user.first_registered_at ? ` · since ${monthYear(user.first_registered_at)}` : ''}
          </p>
          <div className="flex flex-wrap gap-1.5 pt-0.5">
            <StatusChip tone="neutral">
              {registrations.length} booking{registrations.length === 1 ? '' : 's'}
            </StatusChip>
            {activePlanName ? (
              <StatusChip tone="teal" dotColor={activePaidMembership?.plan?.color}>
                {activePlanName}
              </StatusChip>
            ) : (
              <StatusChip tone="neutral">No Guild</StatusChip>
            )}
            {user.is_community_host && (
              <StatusChip tone="confirmed">Community host</StatusChip>
            )}
          </div>
        </div>
      </div>

      {/* Quick actions */}
      <div className="grid grid-cols-3 gap-2.5 max-w-md">
        {waHref ? (
          <Button variant="outline" asChild>
            <a href={waHref} target="_blank" rel="noreferrer">
              <MessageCircle className="w-4 h-4 mr-1.5" />
              Message
            </a>
          </Button>
        ) : (
          <Button variant="outline" disabled>Message</Button>
        )}
        <Button variant="outline" asChild>
          <a href={phoneHref}>
            <Phone className="w-4 h-4 mr-1.5" />
            Call
          </a>
        </Button>
        <Button variant="outline" asChild>
          <Link to={`/bookings/new?phone=${encodeURIComponent(user.phone)}`}>
            Book in
          </Link>
        </Button>
      </div>

      {/* Next booking highlight */}
      {nextBooking && nextBooking.events && (
        <Link
          to={`/bookings/${nextBooking.id}`}
          className="fr-card p-4 flex items-center gap-3.5 hover:bg-[#FBF7F1] transition-colors"
        >
          <DateStub iso={nextBooking.events.date} dark size="md" />
          <div className="min-w-0 flex-1">
            <div className="fr-lbl">Next booking</div>
            <div className="font-bold text-[17px] text-[#1A1A1A] truncate">
              {nextBooking.events.name} · {nextBooking.seats} seat{nextBooking.seats === 1 ? '' : 's'}
            </div>
            <div className="text-sm text-[#5E574C] truncate">
              {formatEventDateLabel(nextBooking.events)}
              {eventPlace(nextBooking.events) ? ` · ${eventPlace(nextBooking.events)}` : ''}
              {nextBooking.payment_status === 'confirmed' ? ' · paid' : ' · pending'}
            </div>
          </div>
          <ChevronRight className="w-4 h-4 text-[#5E574C] shrink-0" />
        </Link>
      )}

      <div className="grid grid-cols-1 lg:grid-cols-2 gap-6 items-start">
        {/* Left column: Bookings */}
        <section className="space-y-2.5">
          <div className="flex items-center justify-between">
            <h2 className="sg text-[20px] font-bold text-[#1A1A1A]">
              Bookings · {registrations.length}
            </h2>
            {registrations.length > 4 && (
              <button
                type="button"
                onClick={() => setShowAllBookings((v) => !v)}
                className="text-sm font-semibold text-[#1A1A1A] hover:underline"
              >
                {showAllBookings ? 'Show fewer' : `See all ${registrations.length}`}
              </button>
            )}
          </div>
          <div className="fr-card overflow-hidden">
            {registrations.length === 0 ? (
              <div className="p-5 text-sm text-[#5E574C]">No event bookings yet.</div>
            ) : (
              visibleBookings.map((r) => (
                <Link
                  key={r.id}
                  to={`/bookings/${r.id}`}
                  className="fr-row justify-between hover:bg-[#FBF7F1]"
                >
                  <div className="flex items-center gap-3 min-w-0">
                    {r.events?.date && <DateStub iso={r.events.date} size="sm" />}
                    <div className="min-w-0">
                      <div className="font-semibold text-[16px] text-[#1A1A1A] truncate">
                        {r.events?.name || 'Event'}
                      </div>
                      <div className="text-sm text-[#5E574C]">
                        {r.seats} seat{r.seats === 1 ? '' : 's'} ·{' '}
                        {r.is_community_host
                          ? 'Host seat'
                          : r.total_amount === 0
                            ? 'Free'
                            : `₹${r.total_amount.toLocaleString('en-IN')}`}
                      </div>
                    </div>
                  </div>
                  <StatusChip
                    tone={
                      r.payment_status === 'confirmed'
                        ? 'confirmed'
                        : r.payment_status === 'cancelled'
                          ? 'cancelled'
                          : 'pending'
                    }
                  >
                    {r.payment_status === 'confirmed'
                      ? 'Confirmed'
                      : r.payment_status === 'cancelled'
                        ? 'Cancelled'
                        : 'Pending'}
                  </StatusChip>
                </Link>
              ))
            )}
          </div>
        </section>

        {/* Right column: Membership & perks + Notes + Details */}
        <div className="space-y-6">
          <section className="space-y-2.5">
            <h2 className="sg text-[20px] font-bold text-[#1A1A1A]">Membership and perks</h2>
            <div className="fr-card overflow-hidden">
              {/* Guild */}
              <div className="fr-row justify-between">
                <div className="min-w-0 flex-1">
                  <div className="font-semibold text-[16px] text-[#1A1A1A]">
                    {activePaidMembership
                      ? `Guild: ${activePlanName}`
                      : 'Guild: not a member'}
                  </div>
                  <div className="text-sm text-[#5E574C]">
                    {activePaidMembership
                      ? activePaidMembership.never_expires
                        ? 'Free host perk · never expires'
                        : `Active till ${shortDate(activePaidMembership.expires_at)}`
                      : 'A plan makes events free up to the seat cap'}
                  </div>
                </div>
                {activePaidMembership ? (
                  <Button variant="outline" size="sm" asChild>
                    <Link to={`/people/guild/${activePaidMembership.id}`}>Manage</Link>
                  </Button>
                ) : (
                  <Button variant="outline" size="sm" asChild>
                    <Link to={`/people/guild/new?phone=${encodeURIComponent(user.phone)}`}>Sell a plan</Link>
                  </Button>
                )}
              </div>

              {/* Store credit */}
              <div className="fr-row justify-between">
                <div className="min-w-0 flex-1">
                  <div className="font-semibold text-[16px] text-[#1A1A1A]">
                    Store credit: ₹{credit_balance.toLocaleString('en-IN')}
                  </div>
                  <div className="text-sm text-[#5E574C]">
                    {lastCreditUse
                      ? `Last activity ${shortDate(lastCreditUse.created_at)}: ${lastCreditUse.amount >= 0 ? '+' : '−'}₹${Math.abs(lastCreditUse.amount).toLocaleString('en-IN')}`
                      : 'Auto-applies on their next booking'}
                  </div>
                </div>
                <Button variant="outline" size="sm" onClick={() => setAdjustOpen(true)}>
                  Adjust
                </Button>
              </div>

              {/* Free spots (giveaways) */}
              <div className="fr-row justify-between">
                <div className="min-w-0 flex-1">
                  <div className="font-semibold text-[16px] text-[#1A1A1A]">
                    Free spots: {unusedPromos.length > 0 ? `${unusedPromos.reduce((s, p) => s + p.remaining_uses, 0)} unused` : 'none'}
                  </div>
                  <div className="text-sm text-[#5E574C]">
                    Giveaway winners get their next booking free
                  </div>
                </div>
                <Button variant="outline" size="sm" asChild>
                  <Link to={`/people/giveaways?new=1&phone=${encodeURIComponent(user.phone)}`}>
                    Give one
                  </Link>
                </Button>
              </div>

              {/* Community host */}
              <div className="fr-row justify-between">
                <div className="min-w-0 flex-1">
                  <div className="font-semibold text-[16px] text-[#1A1A1A]">
                    {user.is_community_host ? 'Community host' : 'Not a community host'}
                  </div>
                  <div className="text-sm text-[#5E574C]">
                    {user.is_community_host
                      ? `Host since ${user.community_host_since ? shortDate(user.community_host_since) : 'recently'}`
                      : 'Hosts run sessions and keep the host perk'}
                  </div>
                </div>
                {user.is_community_host ? (
                  <Button
                    variant="outline"
                    size="sm"
                    disabled={hostSaving}
                    onClick={() => setRemoveHostOpen(true)}
                  >
                    Remove
                  </Button>
                ) : (
                  <Button
                    variant="outline"
                    size="sm"
                    disabled={hostSaving}
                    onClick={() => toggleCommunityHost(true)}
                  >
                    Make host
                  </Button>
                )}
              </div>
            </div>
          </section>

          {/* Notes */}
          <section className="space-y-2.5">
            <div className="flex items-center justify-between">
              <h2 className="sg text-[20px] font-bold text-[#1A1A1A]">Notes</h2>
              {!editingNote && (
                <button
                  type="button"
                  onClick={() => setEditingNote(true)}
                  className="text-sm font-semibold text-[#1A1A1A] hover:underline"
                >
                  {user.notes ? 'Edit' : 'Add note'}
                </button>
              )}
            </div>
            <div className="fr-card p-4">
              {editingNote ? (
                <div className="space-y-3">
                  <Textarea
                    value={noteDraft}
                    onChange={(e) => setNoteDraft(e.target.value)}
                    rows={3}
                    maxLength={1000}
                    placeholder="Admins only — e.g. Brings friends who are new, prefers lighter games."
                  />
                  <div className="flex items-center justify-end gap-2">
                    <Button
                      variant="outline"
                      size="sm"
                      onClick={() => {
                        setNoteDraft(user.notes || '');
                        setEditingNote(false);
                      }}
                      disabled={savingNote}
                    >
                      Cancel
                    </Button>
                    <Button size="sm" onClick={saveNote} disabled={savingNote}>
                      {savingNote ? 'Saving…' : 'Save note'}
                    </Button>
                  </div>
                </div>
              ) : user.notes ? (
                <p className="text-[16px] text-[#1A1A1A] whitespace-pre-wrap">{user.notes}</p>
              ) : (
                <p className="text-sm text-[#5E574C]">No notes yet. Only admins see this.</p>
              )}
            </div>
          </section>

          {/* Details */}
          <section className="space-y-2.5">
            <h2 className="sg text-[20px] font-bold text-[#1A1A1A]">Details</h2>
            <div className="fr-card p-4 space-y-2.5 text-sm">
              <div className="flex items-center justify-between gap-4">
                <span className="text-[#5E574C]">Email</span>
                <span className="font-semibold text-[#1A1A1A] truncate">{user.email || '—'}</span>
              </div>
              <div className="flex items-center justify-between gap-4">
                <span className="text-[#5E574C]">First booking</span>
                <span className="font-semibold text-[#1A1A1A] truncate">
                  {firstBooking?.events?.name
                    ? `${firstBooking.events.name} · ${monthYear(firstBooking.created_at)}`
                    : user.first_registered_at
                      ? monthYear(user.first_registered_at)
                      : '—'}
                </span>
              </div>
              <div className="flex items-center justify-between gap-4">
                <span className="text-[#5E574C]">Came from</span>
                <span className="font-semibold text-[#1A1A1A] capitalize">{user.source || '—'}</span>
              </div>
            </div>
          </section>
        </div>
      </div>

      {/* Adjust credit modal */}
      <Dialog open={adjustOpen} onOpenChange={(o) => { if (!o) setAdjustOpen(false); }}>
        <DialogContent className="bg-[#FFF8F0] border-[#E5DACB]">
          <DialogHeader>
            <DialogTitle className="sg">Adjust store credit for {user.name || user.phone}</DialogTitle>
          </DialogHeader>
          <div className="space-y-3">
            <div className="text-sm text-[#5E574C]">
              Current balance: <strong className="text-[#1A1A1A]">₹{credit_balance.toLocaleString('en-IN')}</strong>
            </div>
            <div className="space-y-1.5">
              <Label>Amount in ₹ (use a minus sign to deduct)</Label>
              <Input
                type="number"
                value={adjustAmount}
                onChange={(e) => setAdjustAmount(e.target.value)}
                placeholder="e.g. 350 or -100"
              />
            </div>
            <div className="space-y-1.5">
              <Label>Reason</Label>
              <Textarea
                value={adjustNote}
                onChange={(e) => setAdjustNote(e.target.value)}
                placeholder="e.g. Refunded cash difference from last Sunday"
                maxLength={500}
              />
            </div>
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={() => setAdjustOpen(false)} disabled={adjustSaving}>
              Cancel
            </Button>
            <Button onClick={submitCreditAdjust} disabled={adjustSaving}>
              {adjustSaving ? 'Saving…' : 'Save adjustment'}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* Remove host confirmation */}
      <Dialog open={removeHostOpen} onOpenChange={(o) => { if (!o) setRemoveHostOpen(false); }}>
        <DialogContent className="bg-[#FFF8F0] border-[#E5DACB]">
          <DialogHeader>
            <DialogTitle className="sg">Remove {user.name || 'this person'} from community hosts?</DialogTitle>
          </DialogHeader>
          <p className="text-sm text-[#5E574C]">
            Their free host perk will stop. Any paid Guild membership and past host sessions stay untouched.
          </p>
          <DialogFooter>
            <Button variant="outline" onClick={() => setRemoveHostOpen(false)} disabled={hostSaving}>
              Keep as host
            </Button>
            <Button variant="destructive" onClick={() => toggleCommunityHost(false)} disabled={hostSaving}>
              {hostSaving ? 'Removing…' : 'Remove host'}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* Embedded edit drawer */}
      {editDrawerOpen && (
        <UserDrawer
          embedded
          userId={user.id}
          onCloseEmbedded={() => setEditDrawerOpen(false)}
          onSaved={load}
        />
      )}
    </div>
  );
}
