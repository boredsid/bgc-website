import { useCallback, useEffect, useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import { ChevronRight, RefreshCw } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { PageHeader, NeedsYouSection } from '@/components/fr';
import { FinanceImportDialog } from '@/components/FinanceImportDialog';
import { fetchAdmin, showApiError } from '@/lib/api';
import { formatInr, formatPaise } from '@/lib/currency';
import { useRevalidate } from '@/lib/revalidate';
import { useSummary } from '@/lib/summary';
import { toast } from 'sonner';
import type {
  Event,
  FinanceCategory,
  FinanceSummary,
  RazorpayOverviewResponse,
} from '@/lib/types';

function firstDayOfMonth(): string {
  const now = new Date();
  return `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-01`;
}

function todayYmd(): string {
  return new Date().toLocaleDateString('en-CA');
}

function currentMonthName(): string {
  return new Intl.DateTimeFormat('en-IN', { month: 'long', timeZone: 'Asia/Kolkata' }).format(new Date());
}

function shortDate(iso?: string | null): string {
  if (!iso) return '—';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '—';
  return d.toLocaleDateString('en-IN', { day: 'numeric', month: 'short', timeZone: 'Asia/Kolkata' });
}

export default function MoneyOverview() {
  const { summary: adminSummary, refresh: refreshAdminSummary } = useSummary();
  const [financeSummary, setFinanceSummary] = useState<FinanceSummary | null>(null);
  const [razorpay, setRazorpay] = useState<RazorpayOverviewResponse | null>(null);
  const [categories, setCategories] = useState<FinanceCategory[]>([]);
  const [events, setEvents] = useState<Event[]>([]);
  const [loading, setLoading] = useState(true);
  const [syncingSettlements, setSyncingSettlements] = useState(false);
  const [importOpen, setImportOpen] = useState(false);

  const dateFrom = firstDayOfMonth();
  const dateTo = todayYmd();
  const monthLabel = currentMonthName();

  const refresh = useCallback(() => {
    setLoading(true);
    Promise.all([
      fetchAdmin<FinanceSummary>(`/api/admin/finance/summary?date_from=${dateFrom}&date_to=${dateTo}`),
      fetchAdmin<RazorpayOverviewResponse>('/api/admin/finance/razorpay/overview').catch(() => null),
      fetchAdmin<{ categories: FinanceCategory[] }>('/api/admin/finance/bootstrap'),
      fetchAdmin<{ events: Event[] }>('/api/admin/events'),
    ])
      .then(([fin, rzp, boot, evts]) => {
        setFinanceSummary(fin);
        if (rzp) setRazorpay(rzp);
        setCategories(boot.categories);
        setEvents(evts.events);
      })
      .catch(showApiError)
      .finally(() => setLoading(false));
  }, [dateFrom, dateTo]);

  useEffect(() => { refresh(); }, [refresh]);
  useRevalidate(refresh);

  async function syncSettlements() {
    setSyncingSettlements(true);
    try {
      const res = await fetchAdmin<{ synced: number; reconciled: number }>(
        '/api/admin/finance/razorpay/sync-settlements',
        { method: 'POST' },
      );
      toast.success(`Synced ${res.synced} payout${res.synced === 1 ? '' : 's'} (${res.reconciled} posted to ledger)`);
      refresh();
    } catch (err) {
      showApiError(err);
    } finally {
      setSyncingSettlements(false);
    }
  }

  const clearingBalance = useMemo(() => {
    if (!financeSummary) return 0;
    const clearing = financeSummary.account_balances.find((a) => a.system_role === 'razorpay_clearing');
    return clearing?.balance ?? 0;
  }, [financeSummary]);

  const monthSettlements = useMemo(() => {
    const list = razorpay?.settlements ?? [];
    const thisMonthPrefix = dateFrom.slice(0, 7);
    const inMonth = list.filter((s) => (s.settled_at || s.created_at || '').startsWith(thisMonthPrefix));
    const totalPaise = inMonth.reduce((sum, s) => sum + (s.net_paise ?? 0), 0);
    return { count: inMonth.length, totalPaise, recent: list.slice(0, 4) };
  }, [razorpay, dateFrom]);

  const eventsById = useMemo(
    () => new Map(events.map((e) => [e.id, e])),
    [events],
  );

  const eventRows = useMemo(() => {
    return (financeSummary?.event_profit ?? []).slice(0, 6);
  }, [financeSummary]);

  const spendCategories = useMemo(() => {
    const list = (financeSummary?.category_spend ?? []).filter((c) => c.amount > 0);
    const max = list.reduce((m, c) => Math.max(m, c.amount), 0);
    return list.slice(0, 6).map((c) => ({
      ...c,
      pct: max > 0 ? Math.max(6, Math.round((c.amount / max) * 100)) : 0,
    }));
  }, [financeSummary]);

  const untrackedCount =
    (financeSummary?.untracked.registrations.length ?? 0)
    + (financeSummary?.untracked.guild_members.length ?? 0);

  const moneyNeedsCount = adminSummary?.needs_you?.rooms.money ?? 0;

  return (
    <div className="space-y-6 pb-4">
      <PageHeader
        section="Money"
        title="Overview"
        actions={
          <>
            <Button
              variant="outline"
              size="sm"
              className="hidden sm:inline-flex"
              onClick={() => setImportOpen(true)}
            >
              Import bank statement
            </Button>
            <Button variant="outline" size="sm" asChild>
              <Link to="/money/ledger/new">Record money</Link>
            </Button>
          </>
        }
      />

      {/* Needs you (Money-scoped: late payments + chargebacks) */}
      {moneyNeedsCount > 0 && (
        <NeedsYouSection
          summary={adminSummary}
          scope="money"
          onActionDone={() => {
            refreshAdminSummary();
            refresh();
          }}
        />
      )}

      {/* Mobile navigation list: In Money */}
      <section className="lg:hidden space-y-2.5">
        <h2 className="sg text-[20px] font-bold text-[#1A1A1A]">In Money</h2>
        <nav className="fr-card overflow-hidden" aria-label="In Money">
          <Link to="/money/payments" className="fr-row justify-between hover:bg-[#FBF7F1]">
            <div className="min-w-0">
              <div className="font-semibold text-[16px] text-[#1A1A1A]">Payments &amp; refunds</div>
              <div className="text-sm text-[#5E574C]">Every Razorpay payment, refund and dispute</div>
            </div>
            <ChevronRight className="w-4 h-4 text-[#5E574C] shrink-0" />
          </Link>
          <Link to="/money/ledger" className="fr-row justify-between hover:bg-[#FBF7F1]">
            <div className="min-w-0">
              <div className="font-semibold text-[16px] text-[#1A1A1A]">Ledger</div>
              <div className="text-sm text-[#5E574C]">Every rupee in and out, import a statement</div>
            </div>
            <ChevronRight className="w-4 h-4 text-[#5E574C] shrink-0" />
          </Link>
          <Link to="/money/plans" className="fr-row justify-between hover:bg-[#FBF7F1]">
            <div className="min-w-0">
              <div className="font-semibold text-[16px] text-[#1A1A1A]">Plans &amp; prices</div>
              <div className="text-sm text-[#5E574C]">Guild plans, what they cost and include</div>
            </div>
            <ChevronRight className="w-4 h-4 text-[#5E574C] shrink-0" />
          </Link>
          <Link to="/money/settings" className="fr-row justify-between hover:bg-[#FBF7F1]">
            <div className="min-w-0">
              <div className="font-semibold text-[16px] text-[#1A1A1A]">Settings</div>
              <div className="text-sm text-[#5E574C]">Accounts, categories, settlement bank</div>
            </div>
            <ChevronRight className="w-4 h-4 text-[#5E574C] shrink-0" />
          </Link>
        </nav>
      </section>

      {loading && !financeSummary ? (
        <div className="fr-card p-6 text-sm text-[#5E574C]">Loading money overview…</div>
      ) : financeSummary && (
        <>
          {/* Editorial summary sentence on desktop */}
          <p className="hidden lg:block sg text-[24px] font-medium text-[#1A1A1A] leading-snug max-w-[62ch]">
            {monthLabel} so far:{' '}
            <strong className="font-bold">{formatInr(financeSummary.totals.income)}</strong> came in and{' '}
            <strong className="font-bold">{formatInr(financeSummary.totals.expenses)}</strong> went out, leaving{' '}
            <strong className="font-bold">{formatInr(financeSummary.totals.surplus)}</strong>.{' '}
            {financeSummary.totals.outstanding_credits !== null && (
              <span className="text-[#5E574C] font-normal">
                Customers hold {formatInr(financeSummary.totals.outstanding_credits)} in store credit.
              </span>
            )}
          </p>

          {/* Untracked reminder banner if any */}
          {untrackedCount > 0 && (
            <div className="fr-card-needs p-4 flex flex-wrap items-center justify-between gap-3">
              <div className="text-sm text-[#1A1A1A]">
                <strong>{untrackedCount} paid {untrackedCount === 1 ? 'record is' : 'records are'} not in the ledger yet.</strong>{' '}
                Assign them to an account in Settings so balances match.
              </div>
              <Button variant="outline" size="sm" asChild>
                <Link to="/money/settings">Review in Settings</Link>
              </Button>
            </div>
          )}

          {/* Mobile 3-card monthly summary */}
          <section className="lg:hidden space-y-2.5">
            <h2 className="sg text-[20px] font-bold text-[#1A1A1A]">{monthLabel} so far</h2>
            <div className="grid grid-cols-3 gap-2.5">
              <div className="fr-card p-3.5">
                <div className="sg text-[18px] font-bold text-[#1A1A1A] tabular-nums">
                  {formatInr(financeSummary.totals.income)}
                </div>
                <div className="text-xs text-[#5E574C] mt-0.5">came in</div>
              </div>
              <div className="fr-card p-3.5">
                <div className="sg text-[18px] font-bold text-[#1A1A1A] tabular-nums">
                  {formatInr(financeSummary.totals.expenses)}
                </div>
                <div className="text-xs text-[#5E574C] mt-0.5">went out</div>
              </div>
              <div className="fr-card p-3.5">
                <div className="sg text-[18px] font-bold text-[#1A1A1A] tabular-nums">
                  {formatInr(financeSummary.totals.surplus)}
                </div>
                <div className="text-xs text-[#5E574C] mt-0.5">left over</div>
              </div>
            </div>
          </section>

          {/* Main 2-column grid */}
          <div className="grid grid-cols-1 xl:grid-cols-[minmax(0,1fr)_360px] gap-6 items-start">
            {/* Left column: By event + Spend by category */}
            <div className="space-y-6 order-2 xl:order-1">
              <section className="space-y-2.5">
                <div className="flex items-center justify-between">
                  <h2 className="sg text-[20px] font-bold text-[#1A1A1A]">By event</h2>
                  <Link to="/events" className="text-sm font-semibold text-[#1A1A1A] hover:underline">
                    All events
                  </Link>
                </div>
                <div className="fr-card overflow-hidden">
                  {eventRows.length === 0 ? (
                    <div className="p-5 text-sm text-[#5E574C]">No event transactions recorded in {monthLabel} yet.</div>
                  ) : (
                    <table className="fr-tbl">
                      <thead>
                        <tr>
                          <th className="w-[42%]">Event</th>
                          <th className="w-[19%]">In</th>
                          <th className="w-[19%]">Out</th>
                          <th className="w-[20%]">Left</th>
                        </tr>
                      </thead>
                      <tbody>
                        {eventRows.map((row) => {
                          const ev = eventsById.get(row.event_id);
                          const isUpcoming = ev ? Date.parse(ev.ends_at ?? ev.date) >= Date.now() : false;
                          return (
                            <tr key={row.event_id} className="hover:bg-[#FBF7F1]">
                              <td>
                                <Link to={`/events/${row.event_id}?tab=money`} className="block">
                                  <div className="font-semibold text-[#1A1A1A] hover:underline">
                                    {row.event_name}
                                  </div>
                                  {ev && (
                                    <div className="text-xs text-[#5E574C]">
                                      {shortDate(ev.date)}{isUpcoming ? ' · upcoming' : ''}
                                    </div>
                                  )}
                                </Link>
                              </td>
                              <td className="sg font-semibold text-[#1A1A1A] tabular-nums">
                                {row.income > 0 ? formatInr(row.income) : '–'}
                              </td>
                              <td className="sg font-semibold text-[#5E574C] tabular-nums">
                                {row.expenses > 0 ? formatInr(row.expenses) : '–'}
                              </td>
                              <td className="sg font-bold text-[#1A1A1A] tabular-nums">
                                {formatInr(row.surplus)}
                              </td>
                            </tr>
                          );
                        })}
                      </tbody>
                    </table>
                  )}
                </div>
              </section>

              <section className="space-y-2.5">
                <h2 className="sg text-[20px] font-bold text-[#1A1A1A]">Spend by category, {monthLabel}</h2>
                <div className="fr-card p-5 space-y-3.5">
                  {spendCategories.length === 0 ? (
                    <div className="text-sm text-[#5E574C]">No expenses recorded this month yet.</div>
                  ) : (
                    spendCategories.map((c) => (
                      <div key={c.category} className="space-y-1.5">
                        <div className="flex items-center justify-between text-sm">
                          <span className="font-medium text-[#1A1A1A]">{c.category}</span>
                          <span className="sg font-semibold text-[#1A1A1A] tabular-nums">
                            {formatInr(c.amount)}
                          </span>
                        </div>
                        <div className="h-2.5 rounded-full bg-[#EDE3D3] overflow-hidden">
                          <div
                            className="h-full rounded-full bg-[#3B362F]"
                            style={{ width: `${c.pct}%` }}
                          />
                        </div>
                      </div>
                    ))
                  )}
                </div>
              </section>
            </div>

            {/* Right column: Razorpay payouts + Accounts */}
            <div className="space-y-5 order-1 xl:order-2">
              <section className="fr-card p-5 space-y-4">
                <div className="space-y-1">
                  <div className="fr-lbl">Razorpay</div>
                  <div className="text-sm text-[#5E574C]">On its way to the bank</div>
                  <div className="sg text-[28px] font-bold text-[#1A1A1A] tabular-nums">
                    {formatInr(clearingBalance)}
                  </div>
                </div>

                {monthSettlements.recent.length > 0 && (
                  <div className="space-y-2 pt-3 border-t border-[#EDE4D8]">
                    {monthSettlements.recent.map((s) => (
                      <div key={s.id} className="flex items-center justify-between text-sm gap-2">
                        <span className="text-[#5E574C] truncate">
                          {shortDate(s.settled_at || s.created_at)}
                          {s.utr ? ` · UTR …${s.utr.slice(-4)}` : ''}
                        </span>
                        <span className="font-semibold text-[#1A1A1A] tabular-nums shrink-0">
                          {formatPaise(s.net_paise)}
                        </span>
                      </div>
                    ))}
                  </div>
                )}

                <div className="flex items-center justify-between text-sm pt-3 border-t border-[#EDE4D8]">
                  <span className="text-[#5E574C]">Paid out in {monthLabel}</span>
                  <span className="font-semibold text-[#1A1A1A] tabular-nums">
                    {formatPaise(monthSettlements.totalPaise)} · {monthSettlements.count} payout{monthSettlements.count === 1 ? '' : 's'}
                  </span>
                </div>

                <Button
                  variant="ghost"
                  size="sm"
                  className="w-full"
                  disabled={syncingSettlements}
                  onClick={syncSettlements}
                >
                  <RefreshCw className={`w-3.5 h-3.5 mr-1.5 ${syncingSettlements ? 'animate-spin' : ''}`} />
                  {syncingSettlements ? 'Syncing payouts…' : 'Sync payouts now'}
                </Button>
              </section>

              {/* Accounts holding money */}
              {financeSummary.account_balances.length > 0 && (
                <section className="fr-card p-5 space-y-3">
                  <div className="flex items-center justify-between">
                    <div className="fr-lbl">Where money sits</div>
                    <Link to="/money/settings" className="text-xs font-semibold text-[#5E574C] hover:text-[#1A1A1A]">
                      Settings
                    </Link>
                  </div>
                  <div className="space-y-2">
                    {financeSummary.account_balances.filter((a) => a.is_active).map((acc) => (
                      <div key={acc.id} className="flex items-center justify-between text-sm">
                        <span className="text-[#1A1A1A] font-medium truncate">{acc.name}</span>
                        <span className="sg font-semibold text-[#1A1A1A] tabular-nums">
                          {formatInr(acc.balance)}
                        </span>
                      </div>
                    ))}
                  </div>
                </section>
              )}
            </div>
          </div>
        </>
      )}

      <FinanceImportDialog
        open={importOpen}
        categories={categories}
        onClose={() => setImportOpen(false)}
        onImported={refresh}
      />
    </div>
  );
}
