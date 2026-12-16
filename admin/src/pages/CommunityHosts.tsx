import { useCallback, useEffect, useMemo, useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { ChevronRight, Plus, Search } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Textarea } from '@/components/ui/textarea';
import { Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { InitialsAvatar, PageHeader, StatusChip } from '@/components/fr';
import { fetchAdmin, showApiError } from '@/lib/api';
import { useRevalidate } from '@/lib/revalidate';
import { parsePhone } from '@/lib/validation';
import { formatPhoneDisplay } from '@/lib/whatsapp';
import { toast } from 'sonner';
import type { CommunityHost } from '@/lib/types';

interface PhoneLookup {
  user: { found: boolean; name: string | null; email: string | null; is_community_host?: boolean };
  membership?: { isMember: boolean; tier: string | null };
}

function tierLabel(host: CommunityHost): string {
  if (!host.membership_tier) return 'No membership';
  const name = host.membership_label
    || host.membership_tier.charAt(0).toUpperCase() + host.membership_tier.slice(1);
  return host.membership_never_expires ? `${name} · never expires` : name;
}

export default function CommunityHosts() {
  const [hosts, setHosts] = useState<CommunityHost[]>([]);
  const [loading, setLoading] = useState(true);
  const [search, setSearch] = useState('');
  const navigate = useNavigate();

  const [addOpen, setAddOpen] = useState(false);
  const [phone, setPhone] = useState('');
  const [name, setName] = useState('');
  const [email, setEmail] = useState('');
  const [notes, setNotes] = useState('');
  const [lookup, setLookup] = useState<PhoneLookup | null>(null);
  const [saving, setSaving] = useState(false);

  const refresh = useCallback(() => {
    setLoading(true);
    fetchAdmin<{ hosts: CommunityHost[] }>('/api/admin/community-hosts')
      .then((r) => setHosts(r.hosts ?? []))
      .catch(showApiError)
      .finally(() => setLoading(false));
  }, []);

  useEffect(() => { refresh(); }, [refresh]);
  useRevalidate(refresh);

  const filteredHosts = useMemo(() => {
    const q = search.trim().toLowerCase();
    const sorted = [...hosts].sort((a, b) => b.sessions_hosted - a.sessions_hosted);
    if (!q) return sorted;
    return sorted.filter(
      (h) =>
        (h.name || '').toLowerCase().includes(q)
        || h.phone.includes(q)
        || (h.community_host_notes || '').toLowerCase().includes(q),
    );
  }, [hosts, search]);

  function resetForm() {
    setPhone('');
    setName('');
    setEmail('');
    setNotes('');
    setLookup(null);
  }

  async function onPhoneBlur() {
    const digits = parsePhone(phone);
    if (digits.length !== 10) return;
    try {
      const r = await fetchAdmin<PhoneLookup>('/api/admin/lookup-phone', {
        method: 'POST',
        body: JSON.stringify({ phone: digits }),
      });
      setLookup(r);
      if (r.user.found) {
        if (r.user.name && !name) setName(r.user.name);
        if (r.user.email && !email) setEmail(r.user.email);
      }
    } catch (e) {
      showApiError(e);
    }
  }

  async function addHost() {
    const digits = parsePhone(phone);
    if (digits.length !== 10) {
      toast.error('Phone must be 10 digits.');
      return;
    }
    if (!name.trim()) {
      toast.error('Please enter a name.');
      return;
    }
    setSaving(true);
    try {
      await fetchAdmin('/api/admin/community-hosts', {
        method: 'POST',
        body: JSON.stringify({
          phone: digits,
          name: name.trim(),
          email: email.trim() || null,
          notes: notes.trim() || null,
        }),
      });
      toast.success(`${name.trim()} added as a community host`);
      setAddOpen(false);
      resetForm();
      refresh();
    } catch (e) {
      showApiError(e);
    } finally {
      setSaving(false);
    }
  }

  return (
    <div className="space-y-5">
      <PageHeader
        section="People"
        backTo="/people"
        backLabel="People"
        title="Community hosts"
        actions={
          <>
            <Button variant="outline" size="sm" onClick={() => setAddOpen(true)}>
              <Plus className="h-4 w-4 mr-1" /> Add host
            </Button>
            <Button size="sm" asChild>
              <Link to="/bookings/host">Give a host a free seat</Link>
            </Button>
          </>
        }
      />

      {/* Teal explainer card */}
      <div className="fr-card-teal p-4 text-sm text-[#1F5048]">
        Every host gets the host perk for good: 20% off events and 10% off REPLAY. A host seat is free and still counts toward capacity.
      </div>

      {/* Search */}
      <div className="relative max-w-sm">
        <Search className="w-4 h-4 text-[#5E574C] absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
        <Input
          type="search"
          value={search}
          onChange={(e) => setSearch(e.target.value)}
          placeholder={`Find one of ${hosts.length} hosts`}
          aria-label={`Find one of ${hosts.length} hosts`}
          className="pl-9 h-10 bg-white border-[#CDBFA9]"
        />
      </div>

      {loading ? (
        <div className="fr-card p-6 text-sm text-[#5E574C]">Loading community hosts…</div>
      ) : filteredHosts.length === 0 ? (
        <div className="fr-card p-8 text-center space-y-2">
          <div className="font-semibold text-[#1A1A1A]">
            {hosts.length === 0 ? 'No community hosts yet' : 'No hosts match your search'}
          </div>
          <p className="text-sm text-[#5E574C]">
            {hosts.length === 0 ? 'Add your first host to grant the free community host perk.' : 'Try another name or note.'}
          </p>
        </div>
      ) : (
        <>
          {/* Mobile cards */}
          <div className="md:hidden fr-card overflow-hidden">
            {filteredHosts.map((h) => (
              <Link
                key={h.id}
                to={`/people/${h.id}`}
                className="fr-row justify-between hover:bg-[#FBF7F1]"
              >
                <div className="flex items-center gap-3 min-w-0">
                  <InitialsAvatar name={h.name || h.phone} tone="teal" size="sm" />
                  <div className="min-w-0">
                    <div className="font-semibold text-[16px] text-[#1A1A1A] truncate">
                      {h.name || formatPhoneDisplay(h.phone)}
                    </div>
                    <div className="text-xs text-[#5E574C] truncate">
                      {h.community_host_notes ? `${h.community_host_notes} · ` : ''}
                      <span>{h.sessions_hosted}</span> session{h.sessions_hosted === 1 ? '' : 's'} · {tierLabel(h)}
                    </div>
                  </div>
                </div>
                <ChevronRight className="w-4 h-4 text-[#5E574C] shrink-0" />
              </Link>
            ))}
          </div>

          {/* Desktop table */}
          <div className="hidden md:block fr-card overflow-hidden">
            <table className="fr-tbl">
              <thead>
                <tr>
                  <th className="w-[26%]">Host</th>
                  <th className="w-[22%]">Notes</th>
                  <th className="w-[14%]">Sessions</th>
                  <th className="w-[24%]">Membership</th>
                  <th className="w-[14%] text-right">Action</th>
                </tr>
              </thead>
              <tbody>
                {filteredHosts.map((h) => (
                  <tr
                    key={h.id}
                    onClick={() => navigate(`/people/${h.id}`)}
                    className="cursor-pointer hover:bg-[#FBF7F1]"
                  >
                    <td>
                      <div className="flex items-center gap-3">
                        <InitialsAvatar name={h.name || h.phone} tone="teal" size="sm" />
                        <div className="min-w-0">
                          <div className="font-semibold text-[#1A1A1A]">{h.name || '—'}</div>
                          <div className="text-xs text-[#5E574C]">{formatPhoneDisplay(h.phone)}</div>
                        </div>
                      </div>
                    </td>
                    <td className="text-sm text-[#5E574C]">
                      {h.community_host_notes || '—'}
                    </td>
                    <td className="sg font-bold text-[#1A1A1A] tabular-nums">
                      {h.sessions_hosted}
                    </td>
                    <td>
                      <StatusChip tone={h.membership_never_expires ? 'teal' : 'neutral'} className="text-xs">
                        {tierLabel(h)}
                      </StatusChip>
                    </td>
                    <td className="text-right" onClick={(e) => e.stopPropagation()}>
                      <Button
                        variant="outline"
                        size="sm"
                        onClick={() => navigate(`/bookings/host?host=${h.id}`)}
                      >
                        Add to event
                      </Button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </>
      )}

      <Dialog open={addOpen} onOpenChange={(o) => { setAddOpen(o); if (!o) resetForm(); }}>
        <DialogContent className="bg-[#FFF8F0] border-[#E5DACB]">
          <DialogHeader>
            <DialogTitle className="sg">Add a community host</DialogTitle>
          </DialogHeader>
          <div className="space-y-3">
            <div className="space-y-1">
              <Label>Phone</Label>
              <Input
                value={phone}
                onChange={(e) => setPhone(e.target.value)}
                onBlur={onPhoneBlur}
                placeholder="10-digit number"
                inputMode="numeric"
              />
            </div>
            {lookup?.user.found && (
              <div className="fr-card-teal p-2.5 text-xs text-[#1F5048]">
                Found an existing person — their details are filled in below.
                {lookup.user.is_community_host && ' They are already a community host.'}
              </div>
            )}
            {lookup && !lookup.user.found && (
              <div className="rounded-xl border border-[#E5DACB] bg-[#F5EFE5] p-2.5 text-xs text-[#5E574C]">
                New to BGC — we&apos;ll create their profile when you add them.
              </div>
            )}
            <div className="space-y-1">
              <Label>Name</Label>
              <Input value={name} onChange={(e) => setName(e.target.value)} />
            </div>
            <div className="space-y-1">
              <Label>Email (optional)</Label>
              <Input value={email} onChange={(e) => setEmail(e.target.value)} />
            </div>
            <div className="space-y-1">
              <Label>What do they host? (optional)</Label>
              <Textarea
                value={notes}
                onChange={(e) => setNotes(e.target.value)}
                maxLength={500}
                placeholder="e.g. Runs Story Mode · Blood on the Clocktower"
              />
            </div>
            <p className="text-xs text-[#5E574C]">
              They get the free host perk for good. If they already hold a paid Guild plan, it stays in force.
            </p>
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={() => setAddOpen(false)} disabled={saving}>Cancel</Button>
            <Button onClick={addHost} disabled={saving}>
              {saving ? 'Adding…' : 'Add host'}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}
