import { useCallback, useEffect, useMemo, useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { MessageCircle, Search, ChevronRight } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { PageHeader, FilterPills, InitialsAvatar } from '@/components/fr';
import { AddPersonDrawer } from '@/components/AddPersonDrawer';
import { fetchAdmin, showApiError } from '@/lib/api';
import { useRevalidate } from '@/lib/revalidate';
import { TIER_NAMES, type GuildTier } from '@/lib/guildPlan';
import { formatPhoneDisplay, whatsappDirectUrl } from '@/lib/whatsapp';
import type { UserListItem } from '@/lib/types';

type PeopleFilter = 'all' | 'guild' | 'hosts' | 'has_credit' | 'new_this_month';

interface UserListCounts {
  all: number;
  guild: number;
  hosts: number;
  has_credit: number;
  new_this_month: number;
}

const PAGE_SIZE = 25;

function shortDate(iso?: string | null): string {
  if (!iso) return '—';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '—';
  return d.toLocaleDateString('en-IN', { day: 'numeric', month: 'short', timeZone: 'Asia/Kolkata' });
}

function monthYear(iso?: string | null): string {
  if (!iso) return '';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '';
  return d.toLocaleDateString('en-IN', { month: 'short', year: 'numeric', timeZone: 'Asia/Kolkata' });
}

function guildDotColor(user: UserListItem): string {
  if (user.active_guild?.color) return user.active_guild.color;
  switch (user.active_guild?.tier) {
    case 'guildmaster': return '#C3A6FF';
    case 'pathfinder': return '#A8E6CF';
    case 'adventurer': return '#FFD166';
    case 'initiate': return '#4ECDC4';
    default: return '#E3D8C6';
  }
}

/**
 * Just the plan's name. The full label ("Pathfinder · ₹4,999 plan · from Dec 2026")
 * is wider than a phone row and pushes the person's name out of view.
 */
function guildChipLabel(user: UserListItem): string | null {
  if (!user.active_guild) return null;
  if (user.active_guild.is_host_perk || user.active_guild.never_expires || user.active_guild.label === 'Community host perk') {
    return 'Host perk';
  }
  return TIER_NAMES[user.active_guild.tier as GuildTier] ?? user.active_guild.tier;
}

export default function UsersList() {
  const navigate = useNavigate();
  const [users, setUsers] = useState<UserListItem[]>([]);
  const [counts, setCounts] = useState<UserListCounts | null>(null);
  const [q, setQ] = useState('');
  const [filter, setFilter] = useState<PeopleFilter>('all');
  const [page, setPage] = useState(0);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [addOpen, setAddOpen] = useState(false);

  const refresh = useCallback(() => {
    setLoading(true);
    const params = new URLSearchParams();
    if (q.trim()) params.set('q', q.trim());
    if (filter !== 'all') params.set('filter', filter);
    fetchAdmin<{ users: UserListItem[]; counts?: UserListCounts }>(`/api/admin/users?${params}`)
      .then((r) => {
        setUsers(r.users ?? []);
        if (r.counts) setCounts(r.counts);
      })
      .catch(showApiError)
      .finally(() => setLoading(false));
  }, [q, filter]);

  useEffect(() => {
    const t = setTimeout(refresh, q ? 200 : 0);
    return () => clearTimeout(t);
  }, [refresh, q]);

  useRevalidate(refresh);

  useEffect(() => {
    setPage(0);
  }, [q, filter]);

  const totalPages = Math.max(1, Math.ceil(users.length / PAGE_SIZE));
  const pagedUsers = useMemo(
    () => users.slice(page * PAGE_SIZE, page * PAGE_SIZE + PAGE_SIZE),
    [users, page],
  );

  useEffect(() => {
    if (pagedUsers.length === 0) {
      setSelectedId(null);
      return;
    }
    if (!selectedId || !pagedUsers.some((u) => u.id === selectedId)) {
      setSelectedId(pagedUsers[0].id);
    }
  }, [pagedUsers, selectedId]);

  const selectedUser = useMemo(
    () => pagedUsers.find((u) => u.id === selectedId) ?? pagedUsers[0] ?? null,
    [pagedUsers, selectedId],
  );

  const filterItems = [
    { value: 'all', label: 'Everyone', count: counts?.all },
    { value: 'guild', label: 'Guild', count: counts?.guild },
    { value: 'hosts', label: 'Hosts', count: counts?.hosts },
    { value: 'has_credit', label: 'Has credit', count: counts?.has_credit },
    { value: 'new_this_month', label: 'New this month', count: counts?.new_this_month },
  ];

  const startIdx = users.length === 0 ? 0 : page * PAGE_SIZE + 1;
  const endIdx = Math.min(users.length, (page + 1) * PAGE_SIZE);

  return (
    <div className="space-y-5">
      <PageHeader
        section="People"
        backTo="/people"
        backLabel="People"
        title="Everyone"
        subtitle="Everyone who has booked, joined the Guild or hosted."
        actions={
          <Button onClick={() => setAddOpen(true)}>Add person</Button>
        }
      />

      {/* Search + filter pills */}
      <div className="flex flex-col md:flex-row md:items-center gap-3">
        <div className="relative md:w-[300px] shrink-0">
          <Search className="w-4 h-4 text-[#5E574C] absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
          <Input
            type="search"
            value={q}
            onChange={(e) => setQ(e.target.value)}
            placeholder="Name or phone"
            aria-label="Name or phone"
            className="pl-9 h-10 bg-white border-[#CDBFA9]"
          />
        </div>
        <FilterPills
          items={filterItems}
          value={filter}
          onChange={(v) => setFilter(v as PeopleFilter)}
        />
      </div>

      {loading ? (
        <div className="fr-card p-6 text-sm text-[#5E574C]">Loading people…</div>
      ) : users.length === 0 ? (
        <div className="fr-card p-8 text-center space-y-2">
          <div className="font-semibold text-[#1A1A1A]">No people match</div>
          <p className="text-sm text-[#5E574C]">Try another name, phone number, or filter.</p>
        </div>
      ) : (
        <>
          {/* Mobile list */}
          <div className="lg:hidden fr-card overflow-hidden">
            {pagedUsers.map((u) => {
              const planLabel = guildChipLabel(u);
              return (
                <Link
                  key={u.id}
                  to={`/people/${u.id}`}
                  className="fr-row hover:bg-[#FBF7F1]"
                >
                  <InitialsAvatar name={u.name || u.phone} size="sm" />
                  <div className="min-w-0 flex-1">
                    <div className="flex items-center justify-between gap-2">
                      <span className="font-semibold text-[#1A1A1A] truncate">{u.name || formatPhoneDisplay(u.phone)}</span>
                      {planLabel && (
                        <span className="inline-flex shrink-0 items-center gap-1.5 rounded-full bg-[#F5EFE5] px-2.5 py-0.5 text-xs font-semibold text-[#3B362F]">
                          <span className="w-2 h-2 rounded-full" style={{ background: guildDotColor(u) }} />
                          {planLabel}
                        </span>
                      )}
                    </div>
                    <div className="text-xs text-[#5E574C] truncate">
                      {formatPhoneDisplay(u.phone)}
                      {u.booking_count !== undefined ? ` · ${u.booking_count} booking${u.booking_count === 1 ? '' : 's'}` : ''}
                      {u.credit_balance > 0 ? ` · ₹${u.credit_balance.toLocaleString('en-IN')} credit` : ''}
                    </div>
                  </div>
                  <ChevronRight className="w-4 h-4 text-[#5E574C] shrink-0" />
                </Link>
              );
            })}
          </div>

          {/* Desktop split view: table + right preview card */}
          <div className="hidden lg:grid lg:grid-cols-1 xl:grid-cols-[minmax(0,1fr)_360px] gap-6 items-start">
            <div className="space-y-3">
              <div className="fr-card overflow-hidden">
                <table className="fr-tbl">
                  <thead>
                    <tr>
                      <th className="w-[34%]">Person</th>
                      <th className="w-[14%]">Bookings</th>
                      <th className="w-[16%]">Latest</th>
                      <th className="w-[22%]">Guild</th>
                      <th className="w-[14%]">Credit</th>
                    </tr>
                  </thead>
                  <tbody>
                    {pagedUsers.map((u) => {
                      const active = selectedUser?.id === u.id;
                      const planLabel = guildChipLabel(u);
                      return (
                        <tr
                          key={u.id}
                          onClick={() => setSelectedId(u.id)}
                          onDoubleClick={() => navigate(`/people/${u.id}`)}
                          className={`cursor-pointer transition-colors ${active ? 'bg-[#FBF7F1]' : 'hover:bg-[#FBF7F1]/70'}`}
                        >
                          <td>
                            <div className="font-semibold text-[#1A1A1A]">{u.name || '—'}</div>
                            <div className="text-xs text-[#5E574C]">{formatPhoneDisplay(u.phone)}</div>
                          </td>
                          <td className="sg font-semibold text-[#1A1A1A] tabular-nums">
                            {u.booking_count ?? '—'}
                          </td>
                          <td className="text-[#5E574C] text-sm">
                            {shortDate(u.latest_booking?.event_date || u.last_registered_at)}
                          </td>
                          <td>
                            {planLabel ? (
                              <span className="inline-flex items-center gap-1.5 rounded-full bg-[#F5EFE5] px-2.5 py-0.5 text-xs font-semibold text-[#3B362F]">
                                <span className="w-2.5 h-2.5 rounded-full shrink-0" style={{ background: guildDotColor(u) }} />
                                {planLabel}
                              </span>
                            ) : (
                              <span className="text-sm text-[#5E574C]">No plan</span>
                            )}
                          </td>
                          <td className="sg font-semibold text-[#1A1A1A] tabular-nums">
                            ₹{(u.credit_balance ?? 0).toLocaleString('en-IN')}
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>

              <div className="flex items-center justify-between text-sm text-[#5E574C]">
                <span>
                  {startIdx}–{endIdx} of {users.length.toLocaleString('en-IN')}
                </span>
                {totalPages > 1 && (
                  <div className="flex items-center gap-2">
                    <Button
                      variant="outline"
                      size="sm"
                      disabled={page === 0}
                      onClick={() => setPage((p) => Math.max(0, p - 1))}
                    >
                      Previous
                    </Button>
                    <Button
                      variant="outline"
                      size="sm"
                      disabled={page >= totalPages - 1}
                      onClick={() => setPage((p) => Math.min(totalPages - 1, p + 1))}
                    >
                      Next
                    </Button>
                  </div>
                )}
              </div>
            </div>

            {/* Sticky right preview card */}
            {selectedUser && (
              <section className="fr-card p-5 space-y-4 sticky top-6">
                <div className="flex items-center gap-3.5">
                  <InitialsAvatar name={selectedUser.name || selectedUser.phone} tone="teal" size="lg" />
                  <div className="min-w-0">
                    <h2 className="sg text-[22px] font-bold text-[#1A1A1A] truncate">
                      {selectedUser.name || formatPhoneDisplay(selectedUser.phone)}
                    </h2>
                    <p className="text-sm text-[#5E574C]">
                      {formatPhoneDisplay(selectedUser.phone)}
                      {selectedUser.first_registered_at ? ` · since ${monthYear(selectedUser.first_registered_at)}` : ''}
                    </p>
                  </div>
                </div>

                <div className="flex flex-wrap gap-2">
                  {whatsappDirectUrl(selectedUser.phone) && (
                    <Button variant="outline" size="sm" asChild>
                      <a href={whatsappDirectUrl(selectedUser.phone)!} target="_blank" rel="noreferrer">
                        <MessageCircle className="w-4 h-4 mr-1.5" />
                        WhatsApp
                      </a>
                    </Button>
                  )}
                  <Button variant="outline" size="sm" asChild>
                    <Link to={`/bookings/new?phone=${encodeURIComponent(selectedUser.phone)}`}>
                      Book in
                    </Link>
                  </Button>
                  <Button variant="ghost" size="sm" asChild>
                    <Link to={`/people/${selectedUser.id}`}>Full profile</Link>
                  </Button>
                </div>

                <div className="grid grid-cols-3 gap-2">
                  <div className="rounded-xl bg-[#FBF7F1] border border-[#EDE4D8] p-3">
                    <div className="sg text-xl font-bold text-[#1A1A1A] tabular-nums">
                      {selectedUser.booking_count ?? 0}
                    </div>
                    <div className="text-xs text-[#5E574C]">bookings</div>
                  </div>
                  <div className="rounded-xl bg-[#FBF7F1] border border-[#EDE4D8] p-3">
                    <div className="sg text-xl font-bold text-[#1A1A1A] tabular-nums">
                      ₹{(selectedUser.credit_balance ?? 0).toLocaleString('en-IN')}
                    </div>
                    <div className="text-xs text-[#5E574C]">credit</div>
                  </div>
                  <div className="rounded-xl bg-[#FBF7F1] border border-[#EDE4D8] p-3">
                    <div className="sg text-base font-bold text-[#1A1A1A] truncate">
                      {guildChipLabel(selectedUser) || 'None'}
                    </div>
                    <div className="text-xs text-[#5E574C]">Guild plan</div>
                  </div>
                </div>

                {selectedUser.next_booking && (
                  <div className="space-y-1 pt-1 border-t border-[#EDE4D8]">
                    <div className="fr-lbl">Next</div>
                    <Link
                      to={`/events/${selectedUser.next_booking.event_id}`}
                      className="text-sm text-[#1A1A1A] hover:underline block"
                    >
                      <strong>{selectedUser.next_booking.event_name || 'Upcoming event'}</strong>
                      {selectedUser.next_booking.event_date ? ` · ${shortDate(selectedUser.next_booking.event_date)}` : ''}
                      {` · ${selectedUser.next_booking.seats} seat${selectedUser.next_booking.seats === 1 ? '' : 's'}`}
                    </Link>
                  </div>
                )}

                <div className="space-y-1 pt-1 border-t border-[#EDE4D8]">
                  <div className="fr-lbl">Notes</div>
                  <p className="text-sm text-[#3B362F]">
                    {selectedUser.notes || <span className="text-[#5E574C]">No notes yet.</span>}
                  </p>
                </div>
              </section>
            )}
          </div>

          {/* Mobile pagination */}
          {totalPages > 1 && (
            <div className="flex lg:hidden items-center justify-between text-sm text-[#5E574C]">
              <span>{startIdx}–{endIdx} of {users.length}</span>
              <div className="flex gap-2">
                <Button variant="outline" size="sm" disabled={page === 0} onClick={() => setPage((p) => p - 1)}>
                  Previous
                </Button>
                <Button variant="outline" size="sm" disabled={page >= totalPages - 1} onClick={() => setPage((p) => p + 1)}>
                  Next
                </Button>
              </div>
            </div>
          )}
        </>
      )}

      <AddPersonDrawer
        open={addOpen}
        onClose={() => setAddOpen(false)}
        onCreated={() => refresh()}
      />
    </div>
  );
}
