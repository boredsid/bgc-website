import { useCallback, useEffect, useMemo, useState } from 'react';
import { Link, useNavigate, useSearchParams } from 'react-router-dom';
import { ExternalLink, RefreshCw, Search } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import {
  FilterPills,
  PageHeader,
  RefundPaymentSheet,
  SeatLatePayerSheet,
  StatusChip,
  type ChipTone,
} from '@/components/fr';
import { ManualPaymentLinkDialog } from '@/components/ManualPaymentLinkDialog';
import { fetchAdmin, showApiError } from '@/lib/api';
import { formatPaise } from '@/lib/currency';
import { useRevalidate } from '@/lib/revalidate';
import { useSummary } from '@/lib/summary';
import { toast } from 'sonner';
import type {
  CorporateEvent,
  Event,
  FinanceCategory,
  NeedsYouLatePayment,
  PaymentDetailResponse,
  UnifiedPaymentItem,
} from '@/lib/types';

type PaymentFilter = 'all' | 'held' | 'refunds' | 'chargebacks' | 'unpaid_links';

interface PaymentsFeedResponse {
  items: UnifiedPaymentItem[];
  counts: {
    all: number;
    held: number;
    refunds: number;
    chargebacks: number;
    unpaid_links: number;
  };
}

const PAGE_SIZE = 25;

function statusTone(key: UnifiedPaymentItem['status_key']): ChipTone {
  switch (key) {
    case 'held': return 'pending';
    case 'paid': return 'confirmed';
    case 'refunded': return 'teal';
    case 'chargeback': return 'cancelled';
    case 'failed': return 'cancelled';
    case 'not_paid':
    default:
      return 'draft';
  }
}

function formatWhen(iso: string): { day: string; time: string } {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return { day: '—', time: '' };
  const todayStr = new Date().toLocaleDateString('en-CA', { timeZone: 'Asia/Kolkata' });
  const itemStr = d.toLocaleDateString('en-CA', { timeZone: 'Asia/Kolkata' });
  const day = itemStr === todayStr
    ? 'Today'
    : d.toLocaleDateString('en-IN', { day: 'numeric', month: 'short', timeZone: 'Asia/Kolkata' });
  const time = d.toLocaleTimeString('en-IN', { hour: 'numeric', minute: '2-digit', hour12: true, timeZone: 'Asia/Kolkata' }).toLowerCase();
  return { day, time };
}

function formatClock(iso?: string | null): string {
  if (!iso) return '';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '';
  return d.toLocaleTimeString('en-IN', { hour: 'numeric', minute: '2-digit', hour12: true, timeZone: 'Asia/Kolkata' }).toLowerCase();
}

export default function PaymentsList() {
  const navigate = useNavigate();
  const [params, setParams] = useSearchParams();
  const { refresh: refreshSummary } = useSummary();
  const filter = ((params.get('filter') as PaymentFilter | null) || 'all');

  const [items, setItems] = useState<UnifiedPaymentItem[]>([]);
  const [counts, setCounts] = useState<PaymentsFeedResponse['counts'] | null>(null);
  const [q, setQ] = useState('');
  const [page, setPage] = useState(0);
  const [loading, setLoading] = useState(true);

  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [detail, setDetail] = useState<PaymentDetailResponse | null>(null);
  const [detailLoading, setDetailLoading] = useState(false);

  const [sendLinkOpen, setSendLinkOpen] = useState(false);
  const [linkCategories, setLinkCategories] = useState<FinanceCategory[]>([]);
  const [linkEvents, setLinkEvents] = useState<Event[]>([]);
  const [linkCorpEvents, setLinkCorpEvents] = useState<CorporateEvent[]>([]);
  const [seatOpen, setSeatOpen] = useState(false);
  const [refundOpen, setRefundOpen] = useState(false);
  const [linkWorking, setLinkWorking] = useState(false);

  useEffect(() => {
    if (!sendLinkOpen || linkCategories.length > 0) return;
    Promise.all([
      fetchAdmin<{ categories: FinanceCategory[] }>('/api/admin/finance/bootstrap'),
      fetchAdmin<{ events: Event[] }>('/api/admin/events'),
      fetchAdmin<{ corporate_events: CorporateEvent[] }>('/api/admin/corporate-events').catch(() => ({ corporate_events: [] })),
    ])
      .then(([boot, evts, corps]) => {
        setLinkCategories(boot.categories);
        setLinkEvents(evts.events);
        setLinkCorpEvents(corps.corporate_events);
      })
      .catch(() => {});
  }, [sendLinkOpen, linkCategories.length]);

  const refresh = useCallback(() => {
    setLoading(true);
    const qs = new URLSearchParams();
    if (filter !== 'all') qs.set('filter', filter);
    if (q.trim()) qs.set('q', q.trim());
    fetchAdmin<PaymentsFeedResponse>(`/api/admin/payments?${qs}`)
      .then((r) => {
        setItems(r.items ?? []);
        setCounts(r.counts ?? null);
      })
      .catch(showApiError)
      .finally(() => setLoading(false));
  }, [filter, q]);

  useEffect(() => {
    const t = setTimeout(refresh, q ? 200 : 0);
    return () => clearTimeout(t);
  }, [refresh, q]);

  useRevalidate(refresh);

  useEffect(() => { setPage(0); }, [filter, q]);

  const totalPages = Math.max(1, Math.ceil(items.length / PAGE_SIZE));
  const pagedItems = useMemo(
    () => items.slice(page * PAGE_SIZE, page * PAGE_SIZE + PAGE_SIZE),
    [items, page],
  );

  useEffect(() => {
    if (pagedItems.length === 0) {
      setSelectedId(null);
      setDetail(null);
      return;
    }
    if (!selectedId || !pagedItems.some((it) => it.id === selectedId)) {
      setSelectedId(pagedItems[0].id);
    }
  }, [pagedItems, selectedId]);

  const selectedItem = useMemo(
    () => pagedItems.find((it) => it.id === selectedId) ?? pagedItems[0] ?? null,
    [pagedItems, selectedId],
  );

  const loadSelectedDetail = useCallback(() => {
    if (!selectedItem || !selectedItem.razorpay_payment_id) {
      setDetail(null);
      return;
    }
    setDetailLoading(true);
    fetchAdmin<PaymentDetailResponse>(`/api/admin/payments/${encodeURIComponent(selectedItem.razorpay_payment_id)}`)
      .then(setDetail)
      .catch(() => setDetail(null))
      .finally(() => setDetailLoading(false));
  }, [selectedItem]);

  useEffect(() => { loadSelectedDetail(); }, [loadSelectedDetail]);

  function setFilter(next: PaymentFilter) {
    const p = new URLSearchParams(params);
    if (next === 'all') p.delete('filter');
    else p.set('filter', next);
    setParams(p);
  }

  async function reconcileUnpaidLink(linkId: string) {
    setLinkWorking(true);
    try {
      const res = await fetchAdmin<{ found_payment?: boolean; message?: string }>(
        `/api/admin/finance/payment-links/${encodeURIComponent(linkId)}/reconcile`,
        { method: 'POST' },
      );
      if (res.found_payment) toast.success('Payment confirmed and posted to ledger');
      else toast.info(res.message || 'Not paid yet');
      refresh();
    } catch (e) {
      showApiError(e);
    } finally {
      setLinkWorking(false);
    }
  }

  async function cancelUnpaidLink(linkId: string) {
    if (!confirm('Cancel this payment link? The recipient will no longer be able to pay through it.')) return;
    setLinkWorking(true);
    try {
      await fetchAdmin(`/api/admin/finance/payment-links/${encodeURIComponent(linkId)}/cancel`, {
        method: 'POST',
      });
      toast.success('Payment link cancelled');
      refresh();
    } catch (e) {
      showApiError(e);
    } finally {
      setLinkWorking(false);
    }
  }

  const filterItems = [
    { value: 'all', label: 'All', count: counts?.all },
    { value: 'held', label: 'Held', count: counts?.held },
    { value: 'refunds', label: 'Refunds', count: counts?.refunds },
    { value: 'chargebacks', label: 'Chargebacks', count: counts?.chargebacks },
    { value: 'unpaid_links', label: 'Links not paid', count: counts?.unpaid_links },
  ];

  const ticketPaise = detail
    ? Math.max(0, detail.payment.amount_paise - (detail.payment.convenience_fee_paise || 0))
    : 0;
  const refundablePaise = detail
    ? Math.max(0, detail.payment.amount_paise - (detail.payment.amount_refunded_paise || 0))
    : 0;

  return (
    <div className="space-y-5">
      <PageHeader
        section="Money"
        backTo="/money"
        backLabel="Money"
        title="Payments & refunds"
        subtitle="Every Razorpay payment, refund and chargeback. Ticket and Guild income reaches the ledger by itself."
        actions={
          <Button variant="outline" size="sm" onClick={() => setSendLinkOpen(true)}>
            Send a payment link
          </Button>
        }
      />

      <div className="flex flex-col md:flex-row md:items-center gap-3">
        <div className="relative md:w-[280px] shrink-0">
          <Search className="w-4 h-4 text-[#5E574C] absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
          <Input
            type="search"
            value={q}
            onChange={(e) => setQ(e.target.value)}
            placeholder="Name, phone or reference"
            aria-label="Name, phone or reference"
            className="pl-9 h-10 bg-white border-[#CDBFA9]"
          />
        </div>
        <FilterPills
          items={filterItems}
          value={filter}
          onChange={(v) => setFilter(v as PaymentFilter)}
        />
      </div>

      {loading ? (
        <div className="fr-card p-6 text-sm text-[#5E574C]">Loading payments…</div>
      ) : items.length === 0 ? (
        <div className="fr-card p-8 text-center space-y-1">
          <div className="font-semibold text-[#1A1A1A]">Nothing here</div>
          <p className="text-sm text-[#5E574C]">No payments, refunds, or links match this filter.</p>
        </div>
      ) : (
        <>
          {/* Mobile feed */}
          <div className="lg:hidden fr-card overflow-hidden">
            {pagedItems.map((it) => {
              const when = formatWhen(it.created_at);
              const isHeld = it.status_key === 'held';
              const targetUrl = it.razorpay_payment_id
                ? `/money/payments/${encodeURIComponent(it.razorpay_payment_id)}`
                : it.registration_id
                  ? `/bookings/${it.registration_id}`
                  : it.guild_member_id
                    ? `/people/guild/${it.guild_member_id}`
                    : null;

              const inner = (
                <div className={`fr-row justify-between ${isHeld ? 'bg-[#FFF4EA]' : 'hover:bg-[#FBF7F1]'}`}>
                  <div className="min-w-0 flex-1">
                    <div className="font-semibold text-[16px] text-[#1A1A1A] truncate">{it.who}</div>
                    <div className="text-xs text-[#5E574C] truncate">
                      {it.for_label} · {when.day} {when.time}
                    </div>
                  </div>
                  <div className="text-right shrink-0 space-y-1">
                    <div className="sg font-bold text-[#1A1A1A] tabular-nums">
                      {it.kind === 'refund' ? '−' : ''}{formatPaise(it.amount_paise)}
                    </div>
                    <StatusChip tone={statusTone(it.status_key)} className="text-[11px]">
                      {it.status_label}
                    </StatusChip>
                  </div>
                </div>
              );

              return targetUrl ? (
                <Link key={it.id} to={targetUrl} className="block">
                  {inner}
                </Link>
              ) : (
                <div key={it.id}>{inner}</div>
              );
            })}
          </div>

          {/* Desktop split view: table + right detail panel */}
          <div className="hidden lg:grid lg:grid-cols-1 xl:grid-cols-[minmax(0,1fr)_360px] gap-6 items-start">
            <div className="space-y-3">
              <div className="fr-card overflow-hidden">
                <table className="fr-tbl">
                  <thead>
                    <tr>
                      <th className="w-[14%]">When</th>
                      <th className="w-[20%]">Who</th>
                      <th className="w-[28%]">For</th>
                      <th className="w-[12%]">Amount</th>
                      <th className="w-[13%]">How</th>
                      <th className="w-[13%]">Status</th>
                    </tr>
                  </thead>
                  <tbody>
                    {pagedItems.map((it) => {
                      const when = formatWhen(it.created_at);
                      const active = selectedItem?.id === it.id;
                      const isHeld = it.status_key === 'held';
                      return (
                        <tr
                          key={it.id}
                          onClick={() => setSelectedId(it.id)}
                          onDoubleClick={() => {
                            if (it.razorpay_payment_id) {
                              navigate(`/money/payments/${encodeURIComponent(it.razorpay_payment_id)}`);
                            }
                          }}
                          className={`cursor-pointer transition-colors ${
                            isHeld
                              ? 'bg-[#FFF4EA]'
                              : active
                                ? 'bg-[#FBF7F1]'
                                : 'hover:bg-[#FBF7F1]/70'
                          }`}
                        >
                          <td>
                            <div className="font-semibold text-sm text-[#1A1A1A]">{when.day}</div>
                            <div className="text-xs text-[#5E574C]">{when.time}</div>
                          </td>
                          <td className="font-semibold text-[#1A1A1A]">{it.who}</td>
                          <td className="text-sm text-[#3B362F]">{it.for_label}</td>
                          <td className="sg font-bold text-[#1A1A1A] tabular-nums">
                            {it.kind === 'refund' ? '−' : ''}{formatPaise(it.amount_paise)}
                          </td>
                          <td className="text-sm text-[#5E574C]">{it.how}</td>
                          <td>
                            <StatusChip tone={statusTone(it.status_key)} className="text-xs">
                              {it.status_label}
                            </StatusChip>
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>

              <div className="flex items-center justify-between text-xs text-[#5E574C]">
                <span>
                  Showing {pagedItems.length} of {items.length}, newest first. Amounts are ticket prices; the buyer&apos;s convenience fee shows on each payment.
                </span>
                {totalPages > 1 && (
                  <div className="flex gap-2">
                    <Button variant="outline" size="sm" disabled={page === 0} onClick={() => setPage((p) => p - 1)}>
                      Previous
                    </Button>
                    <Button variant="outline" size="sm" disabled={page >= totalPages - 1} onClick={() => setPage((p) => p + 1)}>
                      Next
                    </Button>
                  </div>
                )}
              </div>
            </div>

            {/* Right detail panel */}
            {selectedItem && (
              <section className="fr-card p-5 space-y-4 sticky top-6">
                <div className="flex items-start justify-between gap-2">
                  <div className="min-w-0">
                    <div className="fr-lbl">
                      {selectedItem.status_key === 'held'
                        ? 'Late payment'
                        : selectedItem.kind === 'unpaid_link'
                          ? 'Payment link'
                          : selectedItem.kind === 'dispute'
                            ? 'Chargeback'
                            : selectedItem.kind === 'refund'
                              ? 'Refund'
                              : 'Payment'}
                    </div>
                    <h2 className="sg text-[20px] font-bold text-[#1A1A1A] leading-snug mt-0.5">
                      {formatPaise(selectedItem.amount_paise)} {selectedItem.kind === 'refund' ? 'to' : 'from'} {selectedItem.who}
                    </h2>
                    <div className="text-sm text-[#5E574C] mt-0.5">{selectedItem.for_label}</div>
                  </div>
                  <StatusChip tone={statusTone(selectedItem.status_key)}>
                    {selectedItem.status_label}
                  </StatusChip>
                </div>

                {/* Unpaid manual payment link panel */}
                {selectedItem.kind === 'unpaid_link' && (
                  <div className="space-y-3 border-t border-[#EDE4D8] pt-3.5 text-sm">
                    {selectedItem.payment_link_url && (
                      <div className="rounded-xl border border-[#E5DACB] bg-[#FBF7F1] p-2.5 font-mono text-xs break-all">
                        {selectedItem.payment_link_url}
                      </div>
                    )}
                    <div className="flex flex-wrap gap-2">
                      {selectedItem.payment_link_url && (
                        <Button
                          variant="outline"
                          size="sm"
                          onClick={() => {
                            navigator.clipboard?.writeText(selectedItem.payment_link_url!).then(() => toast.success('Link copied'));
                          }}
                        >
                          Copy link
                        </Button>
                      )}
                      {selectedItem.manual_link_id && (
                        <>
                          <Button
                            variant="outline"
                            size="sm"
                            disabled={linkWorking}
                            onClick={() => reconcileUnpaidLink(selectedItem.manual_link_id!)}
                          >
                            <RefreshCw className={`w-3.5 h-3.5 mr-1 ${linkWorking ? 'animate-spin' : ''}`} />
                            Check status
                          </Button>
                          <Button
                            variant="destructive"
                            size="sm"
                            disabled={linkWorking}
                            onClick={() => cancelUnpaidLink(selectedItem.manual_link_id!)}
                          >
                            Cancel link
                          </Button>
                        </>
                      )}
                    </div>
                  </div>
                )}

                {/* Razorpay payment detail */}
                {selectedItem.razorpay_payment_id && (
                  detailLoading ? (
                    <div className="text-sm text-[#5E574C] py-2">Loading payment details…</div>
                  ) : detail ? (
                    <div className="space-y-4">
                      {/* Mini timeline */}
                      {detail.order && (
                        <div className="space-y-2 text-xs border-t border-[#EDE4D8] pt-3.5">
                          <div className="flex gap-3">
                            <span className="text-[#5E574C] w-16 shrink-0">{formatClock(detail.order.created_at)}</span>
                            <span className="text-[#1A1A1A]">Hold created for checkout</span>
                          </div>
                          {detail.payment.needs_attention && detail.order.expires_at && (
                            <div className="flex gap-3">
                              <span className="text-[#5E574C] w-16 shrink-0">{formatClock(detail.order.expires_at)}</span>
                              <span className="text-[#1A1A1A]">Hold ran out while paying</span>
                            </div>
                          )}
                          <div className="flex gap-3">
                            <span className="text-[#5E574C] w-16 shrink-0">{formatClock(detail.payment.captured_at || detail.payment.created_at)}</span>
                            <span className="text-[#1A1A1A]">
                              Paid {formatPaise(ticketPaise)} by {detail.payment.method?.toUpperCase() || 'Razorpay'}
                            </span>
                          </div>
                        </div>
                      )}

                      {/* Needs attention callout */}
                      {detail.payment.needs_attention && (
                        <div className="rounded-xl bg-[#FFF4EA] border border-[#F4C9A3] p-3.5 space-y-2.5">
                          <p className="text-xs text-[#1A1A1A]">
                            Razorpay is holding it until you choose.
                            {detail.event_taken !== null && detail.event_capacity !== null && (
                              <> Seating them makes it {detail.event_taken + (detail.payment.registrations?.seats ?? 1)} of {detail.event_capacity}.</>
                            )}
                          </p>
                          <div className="flex flex-col gap-2">
                            <Button variant="decision" size="sm" onClick={() => setSeatOpen(true)}>
                              Seat {selectedItem.who.split(' ')[0]}
                              {detail.event_taken !== null && detail.event_capacity !== null
                                ? ` (${detail.event_taken + (detail.payment.registrations?.seats ?? 1)} of ${detail.event_capacity})`
                                : ''}
                            </Button>
                            {refundablePaise > 0 && (
                              <Button variant="outline" size="sm" onClick={() => setRefundOpen(true)}>
                                Refund {formatPaise(refundablePaise)}
                              </Button>
                            )}
                          </div>
                        </div>
                      )}

                      {/* Breakdown */}
                      <div className="space-y-2 text-sm border-t border-[#EDE4D8] pt-3.5">
                        <div className="flex justify-between gap-2">
                          <span className="text-[#5E574C]">Ticket / plan</span>
                          <span className="font-semibold text-[#1A1A1A]">{formatPaise(ticketPaise)}</span>
                        </div>
                        {(detail.payment.convenience_fee_paise || 0) > 0 && (
                          <div className="flex justify-between gap-2">
                            <span className="text-[#5E574C]">Convenience fee, paid by buyer</span>
                            <span className="font-semibold text-[#1A1A1A]">{formatPaise(detail.payment.convenience_fee_paise)}</span>
                          </div>
                        )}
                        {detail.payment.acquirer_rrn && (
                          <div className="flex justify-between gap-2">
                            <span className="text-[#5E574C]">Bank reference</span>
                            <span className="font-semibold text-[#1A1A1A]">ending {detail.payment.acquirer_rrn.slice(-4)}</span>
                          </div>
                        )}
                      </div>

                      <div className="flex flex-wrap items-center justify-between gap-2 pt-2 border-t border-[#EDE4D8]">
                        <Link
                          to={`/money/payments/${encodeURIComponent(detail.payment.razorpay_payment_id)}`}
                          className="text-sm font-semibold text-[#1A1A1A] hover:underline"
                        >
                          Full page
                        </Link>
                        <a
                          href={`https://dashboard.razorpay.com/app/payments/${detail.payment.razorpay_payment_id}`}
                          target="_blank"
                          rel="noreferrer"
                          className="inline-flex items-center gap-1 text-sm font-semibold text-[#1A1A1A] hover:underline"
                        >
                          Open in Razorpay
                          <ExternalLink className="w-3.5 h-3.5" />
                        </a>
                      </div>
                    </div>
                  ) : null
                )}
              </section>
            )}
          </div>
        </>
      )}

      <ManualPaymentLinkDialog
        open={sendLinkOpen}
        categories={linkCategories}
        events={linkEvents}
        corporateEvents={linkCorpEvents}
        onClose={() => setSendLinkOpen(false)}
        onCreated={refresh}
      />

      <SeatLatePayerSheet
        payment={
          detail && seatOpen
            ? ({
                ...detail.payment,
                event_taken: detail.event_taken,
                event_capacity: detail.event_capacity,
              } as NeedsYouLatePayment)
            : null
        }
        onClose={() => setSeatOpen(false)}
        onResolved={() => {
          setSeatOpen(false);
          refresh();
          refreshSummary();
          loadSelectedDetail();
        }}
        onSwitchToRefund={() => {
          setSeatOpen(false);
          setRefundOpen(true);
        }}
      />

      <RefundPaymentSheet
        target={
          detail && refundOpen
            ? {
                razorpayPaymentId: detail.payment.razorpay_payment_id,
                customerName: selectedItem?.who || 'Guest',
                methodLabel: detail.payment.method?.toUpperCase() || 'Razorpay',
                rrnLast4: detail.payment.acquirer_rrn?.slice(-4) || null,
                refundablePaise,
              }
            : null
        }
        onClose={() => setRefundOpen(false)}
        onRefunded={() => {
          setRefundOpen(false);
          refresh();
          refreshSummary();
          loadSelectedDetail();
        }}
      />
    </div>
  );
}
