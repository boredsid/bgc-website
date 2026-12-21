import { useCallback, useEffect, useMemo, useState } from 'react';
import { Link, useNavigate, useSearchParams } from 'react-router-dom';
import { MessageCircle } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { CancelBookingDialog } from '@/components/CancelBookingDialog';
import { PageHeader, FilterPills, InitialsAvatar, StatusChip } from '@/components/fr';
import { fetchAdmin, showApiError } from '@/lib/api';
import { useRevalidate } from '@/lib/revalidate';
import { formatInr, memberPlanShort, todayIstYmd } from '@/lib/guildPlan';
import { copyWhatsAppBroadcast, whatsappDirectUrl } from '@/lib/whatsapp';
import type { GuildMember } from '@/lib/types';

const API_BASE = (import.meta.env.VITE_API_BASE as string | undefined) ?? '';

type GuildTab = 'paid' | 'ending' | 'hosts' | 'ended' | 'all';

function tierDotColor(m: GuildMember): string {
  if (m.plan?.color) return m.plan.color;
  if (m.never_expires || m.source === 'community_host') return '#E3D8C6';
  switch (m.tier) {
    case 'guildmaster': return '#C3A6FF';
    case 'pathfinder': return '#A8E6CF';
    case 'adventurer': return '#FFD166';
    case 'initiate': return '#4ECDC4';
    default: return '#E3D8C6';
  }
}

function shortDate(ymd?: string | null): string {
  if (!ymd) return '—';
  const d = new Date(`${ymd.slice(0, 10)}T00:00:00+05:30`);
  if (Number.isNaN(d.getTime())) return ymd;
  return d.toLocaleDateString('en-IN', { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'Asia/Kolkata' });
}

function monthYear(ymd?: string | null): string {
  if (!ymd) return '—';
  const d = new Date(`${ymd.slice(0, 10)}T00:00:00+05:30`);
  if (Number.isNaN(d.getTime())) return ymd;
  return d.toLocaleDateString('en-IN', { month: 'short', year: 'numeric', timeZone: 'Asia/Kolkata' });
}

function weekdayShortDate(ymd?: string | null): string {
  if (!ymd) return '—';
  const d = new Date(`${ymd.slice(0, 10)}T00:00:00+05:30`);
  if (Number.isNaN(d.getTime())) return ymd;
  return d.toLocaleDateString('en-IN', { weekday: 'short', day: 'numeric', month: 'short', timeZone: 'Asia/Kolkata' });
}

function isEndingWithinDays(m: GuildMember, days: number, today: string): boolean {
  if (m.status !== 'paid' || m.never_expires || !m.expires_at) return false;
  if (m.expires_at < today) return false;
  const endMs = Date.parse(`${m.expires_at.slice(0, 10)}T23:59:59+05:30`);
  return endMs - Date.now() <= days * 86400_000;
}

export default function GuildList() {
  const navigate = useNavigate();
  const [params, setParams] = useSearchParams();
  const tabParam = (params.get('tab') as GuildTab | null) || 'paid';
  const [members, setMembers] = useState<GuildMember[]>([]);
  const [loading, setLoading] = useState(true);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [cancelTarget, setCancelTarget] = useState<GuildMember | null>(null);

  const refresh = useCallback(() => {
    setLoading(true);
    fetchAdmin<{ members: GuildMember[] }>('/api/admin/guild-members')
      .then((r) => setMembers(r.members ?? []))
      .catch(showApiError)
      .finally(() => setLoading(false));
  }, []);

  useEffect(() => { refresh(); }, [refresh]);
  useRevalidate(refresh);

  const today = todayIstYmd();

  const buckets = useMemo(() => {
    const paid = members.filter(
      (m) => m.status === 'paid' && !m.never_expires && m.source !== 'community_host' && m.expires_at >= today,
    );
    const hosts = members.filter(
      (m) => m.status === 'paid' && (m.never_expires || m.source === 'community_host'),
    );
    const ending = paid
      .filter((m) => isEndingWithinDays(m, 7, today))
      .sort((a, b) => a.expires_at.localeCompare(b.expires_at));
    const ended = members.filter(
      (m) => m.status === 'cancelled' || (m.status === 'paid' && !m.never_expires && m.expires_at < today),
    );
    return { paid, hosts, ending, ended, all: members };
  }, [members, today]);

  const visibleMembers = useMemo(() => {
    switch (tabParam) {
      case 'ending': return buckets.ending;
      case 'hosts': return buckets.hosts;
      case 'ended': return buckets.ended;
      case 'all': return buckets.all;
      case 'paid':
      default:
        return buckets.paid;
    }
  }, [buckets, tabParam]);

  useEffect(() => {
    if (visibleMembers.length === 0) {
      setSelectedId(null);
      return;
    }
    if (!selectedId || !visibleMembers.some((m) => m.id === selectedId)) {
      setSelectedId(visibleMembers[0].id);
    }
  }, [visibleMembers, selectedId]);

  const selectedMember = useMemo(
    () => visibleMembers.find((m) => m.id === selectedId) ?? visibleMembers[0] ?? null,
    [visibleMembers, selectedId],
  );

  function setTab(next: GuildTab) {
    const p = new URLSearchParams(params);
    if (next === 'paid') p.delete('tab');
    else p.set('tab', next);
    setParams(p);
  }

  function renewalMessage(m: GuildMember): string {
    const first = (m.user_name || '').split(' ')[0];
    return `Hi${first ? ` ${first}` : ''}! Friendly reminder from Board Game Company that your ${memberPlanShort(m)} Guild membership ends ${weekdayShortDate(m.expires_at)}. Reply if you'd like us to send a renewal link!`;
  }

  async function remindAllEnding() {
    if (buckets.ending.length === 0) return;
    const msg =
      "Hi! Friendly reminder from Board Game Company that your Guild membership ends this week. Reply if you'd like us to send a renewal link!";
    await copyWhatsAppBroadcast(
      buckets.ending.map((m) => m.user_phone),
      msg,
      `Copied ${buckets.ending.length} numbers + renewal reminder`,
    );
  }

  const filterItems = [
    { value: 'paid', label: 'Paid', count: buckets.paid.length },
    { value: 'ending', label: 'Ending this week', count: buckets.ending.length },
    { value: 'hosts', label: 'Hosts', count: buckets.hosts.length },
    { value: 'ended', label: 'Ended', count: buckets.ended.length },
    { value: 'all', label: 'All', count: buckets.all.length },
  ];

  return (
    <div className="space-y-5">
      <PageHeader
        section="People"
        backTo="/people"
        backLabel="People"
        title="Guild members"
        actions={
          <>
            <Button variant="outline" size="sm" asChild className="hidden md:inline-flex">
              <Link to="/money/plans">Plans &amp; prices</Link>
            </Button>
            <Button
              variant="outline"
              size="sm"
              className="hidden md:inline-flex"
              onClick={() => { window.location.href = `${API_BASE}/api/admin/guild-members/export`; }}
            >
              Export CSV
            </Button>
            <Button size="sm" asChild>
              <Link to="/people/guild/new">Sell a membership</Link>
            </Button>
          </>
        }
      />

      {/* Mobile stat cards + ending this week */}
      <div className="lg:hidden space-y-4">
        <div className="grid grid-cols-2 gap-3">
          <div className="fr-card p-4">
            <div className="sg text-[26px] font-bold text-[#1A1A1A] tabular-nums">{buckets.paid.length}</div>
            <div className="text-sm text-[#5E574C]">paid members</div>
          </div>
          <div className="fr-card p-4">
            <div className="sg text-[26px] font-bold text-[#1A1A1A] tabular-nums">{buckets.hosts.length}</div>
            <div className="text-sm text-[#5E574C]">hosts with the perk</div>
          </div>
        </div>

        {buckets.ending.length > 0 && (
          <section className="space-y-2">
            <div className="flex items-center justify-between">
              <h2 className="sg text-[20px] font-bold text-[#1A1A1A]">Ending this week</h2>
              <Button variant="ghost" size="sm" onClick={remindAllEnding}>
                Remind all
              </Button>
            </div>
            <div className="fr-card overflow-hidden">
              {buckets.ending.map((m) => {
                const wa = whatsappDirectUrl(m.user_phone, renewalMessage(m));
                return (
                  <div key={m.id} className="fr-row justify-between">
                    <Link to={`/people/guild/${m.id}`} className="min-w-0 flex-1">
                      <div className="font-semibold text-[16px] text-[#1A1A1A] truncate">
                        {m.user_name || m.user_phone}
                      </div>
                      <div className="text-sm text-[#9A3F05] font-medium">
                        {memberPlanShort(m)} · ends {weekdayShortDate(m.expires_at)}
                      </div>
                    </Link>
                    {wa && (
                      <Button variant="outline" size="sm" asChild>
                        <a href={wa} target="_blank" rel="noreferrer">Remind</a>
                      </Button>
                    )}
                  </div>
                );
              })}
            </div>
          </section>
        )}
      </div>

      <FilterPills
        items={filterItems}
        value={tabParam}
        onChange={(v) => setTab(v as GuildTab)}
      />

      {loading ? (
        <div className="fr-card p-6 text-sm text-[#5E574C]">Loading Guild members…</div>
      ) : visibleMembers.length === 0 ? (
        <div className="fr-card p-8 text-center space-y-2">
          <div className="font-semibold text-[#1A1A1A]">No Guild members here</div>
          <p className="text-sm text-[#5E574C]">Try another tab or sell a membership.</p>
        </div>
      ) : (
        <>
          {/* Mobile member list */}
          <div className="lg:hidden fr-card overflow-hidden">
            {visibleMembers.map((m) => (
              <Link
                key={m.id}
                to={`/people/guild/${m.id}`}
                className="fr-row justify-between hover:bg-[#FBF7F1]"
              >
                <div className="flex items-center gap-3 min-w-0">
                  <InitialsAvatar name={m.user_name || m.user_phone} size="sm" />
                  <div className="min-w-0">
                    <div className="font-semibold text-[16px] text-[#1A1A1A] truncate">
                      {m.user_name || m.user_phone}
                    </div>
                    <div className="flex items-center gap-2 mt-0.5 flex-wrap">
                      <StatusChip tone="neutral" dotColor={tierDotColor(m)} className="text-xs">
                        {memberPlanShort(m)}
                      </StatusChip>
                      <span className="text-xs text-[#5E574C]">
                        {m.never_expires
                          ? 'never expires'
                          : m.starts_at > today
                            ? `starts ${shortDate(m.starts_at)} · till ${monthYear(m.expires_at)}`
                            : `till ${monthYear(m.expires_at)}`}
                      </span>
                    </div>
                  </div>
                </div>
                {m.status !== 'paid' && (
                  <StatusChip tone={m.status === 'cancelled' ? 'cancelled' : 'pending'}>
                    {m.status === 'cancelled' ? 'Cancelled' : 'Pending'}
                  </StatusChip>
                )}
              </Link>
            ))}
          </div>

          {/* Desktop split view: table + right member detail card */}
          <div className="hidden lg:grid lg:grid-cols-1 xl:grid-cols-[minmax(0,1fr)_360px] gap-6 items-start">
            <div className="fr-card overflow-hidden">
              <table className="fr-tbl">
                <thead>
                  <tr>
                    <th className="w-[28%]">Member</th>
                    <th className="w-[22%]">Plan</th>
                    <th className="w-[16%]">Started</th>
                    <th className="w-[18%]">Ends</th>
                    <th className="w-[16%]">Tag-alongs</th>
                  </tr>
                </thead>
                <tbody>
                  {visibleMembers.map((m) => {
                    const active = selectedMember?.id === m.id;
                    const endingSoon = isEndingWithinDays(m, 7, today);
                    const totalTagAlongs = m.plan?.tag_along_seats ?? null;
                    return (
                      <tr
                        key={m.id}
                        onClick={() => setSelectedId(m.id)}
                        onDoubleClick={() => navigate(`/people/guild/${m.id}`)}
                        className={`cursor-pointer transition-colors ${active ? 'bg-[#FBF7F1]' : 'hover:bg-[#FBF7F1]/70'}`}
                      >
                        <td className="font-semibold text-[#1A1A1A]">
                          {m.user_name || m.user_phone}
                          {m.status !== 'paid' && (
                            <span className="ml-2 text-xs font-normal text-[#5E574C]">({m.status})</span>
                          )}
                        </td>
                        <td>
                          <StatusChip tone="neutral" dotColor={tierDotColor(m)} className="text-xs">
                            {memberPlanShort(m)}
                          </StatusChip>
                        </td>
                        <td className="text-sm text-[#5E574C]">
                          {m.starts_at > today ? (
                            <span className="font-medium text-[#1F5048]">Starts {shortDate(m.starts_at)}</span>
                          ) : (
                            shortDate(m.starts_at)
                          )}
                        </td>
                        <td className={endingSoon ? 'text-sm font-bold text-[#9A3F05]' : 'text-sm text-[#1A1A1A]'}>
                          {m.never_expires
                            ? 'Never'
                            : endingSoon
                              ? weekdayShortDate(m.expires_at)
                              : monthYear(m.expires_at)}
                        </td>
                        <td className="sg font-semibold text-sm text-[#1A1A1A] tabular-nums">
                          {m.plan?.tag_along_kind === 'second_seat'
                            ? `${m.plan.tag_along_percent ?? 0}% 2nd`
                            : totalTagAlongs !== null
                              ? `${m.plus_ones_used} of ${totalTagAlongs}`
                              : `${m.plus_ones_used}`}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>

            {selectedMember && (
              <section className="fr-card p-5 space-y-4 sticky top-6">
                <div className="flex items-start justify-between gap-2">
                  <div className="space-y-1 min-w-0">
                    <Link
                      to={`/people/${selectedMember.user_id}`}
                      className="sg text-[22px] font-bold text-[#1A1A1A] hover:underline block truncate"
                    >
                      {selectedMember.user_name || selectedMember.user_phone}
                    </Link>
                    <StatusChip tone="neutral" dotColor={tierDotColor(selectedMember)}>
                      {memberPlanShort(selectedMember)}
                    </StatusChip>
                  </div>
                  {isEndingWithinDays(selectedMember, 7, today) ? (
                    <StatusChip tone="pending">Ends {weekdayShortDate(selectedMember.expires_at)}</StatusChip>
                  ) : selectedMember.status !== 'paid' ? (
                    <StatusChip tone={selectedMember.status === 'cancelled' ? 'cancelled' : 'pending'}>
                      {selectedMember.status === 'cancelled' ? 'Cancelled' : 'Pending'}
                    </StatusChip>
                  ) : null}
                </div>

                <div className="space-y-2.5 text-sm border-t border-[#EDE4D8] pt-3.5">
                  <div className="flex justify-between gap-3">
                    <span className="text-[#5E574C]">Plan version</span>
                    <span className="font-semibold text-[#1A1A1A] text-right">
                      {selectedMember.plan
                        ? `${selectedMember.plan.name} v${selectedMember.plan.version} · ₹${selectedMember.plan.price_inr.toLocaleString('en-IN')} · ${selectedMember.plan.term_months}m`
                        : memberPlanShort(selectedMember)}
                    </span>
                  </div>
                  <div className="flex justify-between gap-3">
                    <span className="text-[#5E574C]">Paid</span>
                    <span className="font-semibold text-[#1A1A1A] text-right">
                      {selectedMember.amount === 0
                        ? 'Free'
                        : `₹${selectedMember.amount.toLocaleString('en-IN')} · ${selectedMember.payment_provider === 'razorpay' ? 'Razorpay' : (selectedMember.payment_method?.toUpperCase() || 'UPI')}`}
                    </span>
                  </div>
                  {(selectedMember.promo_name || (selectedMember.promo_discount_inr ?? 0) > 0) && (
                    <div className="flex justify-between gap-3">
                      <span className="text-[#5E574C]">Sale</span>
                      <span className="font-semibold text-[#1F5048] text-right">
                        {selectedMember.promo_name || 'Promo'}
                        {(selectedMember.promo_discount_inr ?? 0) > 0
                          ? ` (−${formatInr(selectedMember.promo_discount_inr!)})`
                          : ''}
                      </span>
                    </div>
                  )}
                  <div className="flex justify-between gap-3">
                    <span className="text-[#5E574C]">Covers</span>
                    <span className="font-semibold text-[#1A1A1A] text-right">
                      {selectedMember.plan?.seat_discount_cap_inr
                        ? `Up to ₹${selectedMember.plan.seat_discount_cap_inr.toLocaleString('en-IN')} a ticket`
                        : `${selectedMember.plan?.event_discount_percent ?? 100}% off events`}
                    </span>
                  </div>
                  <div className="flex justify-between gap-3">
                    <span className="text-[#5E574C]">REPLAY</span>
                    <span className="font-semibold text-[#1A1A1A] text-right">
                      {selectedMember.plan?.replay_discount_percent
                        ? `${selectedMember.plan.replay_discount_percent}% off`
                        : 'No discount on this plan'}
                    </span>
                  </div>
                </div>

                <div className="space-y-2 pt-2 border-t border-[#EDE4D8]">
                  {!selectedMember.never_expires && whatsappDirectUrl(selectedMember.user_phone, renewalMessage(selectedMember)) && (
                    <Button variant="outline" className="w-full" asChild>
                      <a
                        href={whatsappDirectUrl(selectedMember.user_phone, renewalMessage(selectedMember))!}
                        target="_blank"
                        rel="noreferrer"
                      >
                        <MessageCircle className="w-4 h-4 mr-1.5" />
                        Send renewal reminder
                      </a>
                    </Button>
                  )}
                  <Button variant="outline" className="w-full" asChild>
                    <Link to={`/people/guild/${selectedMember.id}`}>
                      Edit or change plan
                    </Link>
                  </Button>
                  {selectedMember.status !== 'cancelled' && !selectedMember.never_expires && (
                    <Button
                      variant="destructive"
                      className="w-full"
                      onClick={() => setCancelTarget(selectedMember)}
                    >
                      Cancel membership
                    </Button>
                  )}
                </div>

                <p className="text-xs text-[#5E574C]">
                  They keep the terms they bought even if plan prices change later.
                </p>
              </section>
            )}
          </div>
        </>
      )}

      {cancelTarget && (
        <CancelBookingDialog
          open
          entityType="guild"
          entityId={cancelTarget.id}
          customerName={cancelTarget.user_name || cancelTarget.user_phone}
          itemLabel={`Guild Path — ${memberPlanShort(cancelTarget)}`}
          isPaid={cancelTarget.status === 'paid'}
          baseAmountInr={cancelTarget.amount}
          creditsAppliedInr={cancelTarget.credits_applied || 0}
          convenienceFeePaise={cancelTarget.convenience_fee_paise}
          razorpayPaymentId={cancelTarget.razorpay_payment_id}
          alreadyRefundedPaise={cancelTarget.refunded_amount_paise ?? 0}
          allowRazorpayRefund
          onClose={() => setCancelTarget(null)}
          onCancelled={refresh}
        />
      )}
    </div>
  );
}
