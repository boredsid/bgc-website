import { useCallback, useEffect, useMemo, useState } from 'react';
import { Link, useNavigate, useSearchParams } from 'react-router-dom';
import {
  AlertTriangle,
  ArrowDownCircle,
  ArrowRightLeft,
  ArrowUpCircle,
  Check,
  Copy,
  Download,
  ExternalLink,
  Link2,
  MessageCircle,
  Plus,
  RefreshCw,
  RotateCcw,
  Settings,
  ShieldAlert,
  Upload,
  WalletCards,
  XCircle,
} from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import DataTable, { type Column } from '@/components/DataTable';
import MobileCardList, { type CardField } from '@/components/MobileCardList';
import { FinanceSettingsDialog } from '@/components/FinanceSettingsDialog';
import { FinanceImportDialog } from '@/components/FinanceImportDialog';
import { FinanceReconcileDialog } from '@/components/FinanceReconcileDialog';
import { RazorpayRefundDialog } from '@/components/RazorpayDetailsCard';
import { ManualPaymentLinkDialog, buildWhatsAppShareUrl } from '@/components/ManualPaymentLinkDialog';
import { fetchAdmin, showApiError } from '@/lib/api';
import { formatInr, formatPaise } from '@/lib/currency';
import { useRevalidate } from '@/lib/revalidate';
import { toast } from 'sonner';
import type {
  CorporateEvent,
  Event,
  FinanceAccount,
  FinanceCategory,
  FinanceSummary,
  FinanceTransaction,
  ManualPaymentLink,
  RazorpayOverviewResponse,
} from '@/lib/types';

const API_BASE = (import.meta.env.VITE_API_BASE as string | undefined) ?? '';

const inr = formatInr;

function firstDayOfMonth(): string {
  const now = new Date();
  return `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-01`;
}

function today(): string {
  return new Date().toLocaleDateString('en-CA');
}

function MetricCard({
  label,
  value,
  tone,
}: {
  label: string;
  value: string;
  tone?: 'positive' | 'negative' | 'neutral';
}) {
  const toneClass = tone === 'positive'
    ? 'text-emerald-700'
    : tone === 'negative' ? 'text-red-700' : '';
  return (
    <Card>
      <CardContent className="p-4">
        <div className="text-xs text-muted-foreground">{label}</div>
        <div className={`text-2xl font-semibold mt-1 ${toneClass}`}>{value}</div>
      </CardContent>
    </Card>
  );
}

export default function Finance() {
  const [params, setParams] = useSearchParams();
  const dateFrom = params.get('date_from') || firstDayOfMonth();
  const dateTo = params.get('date_to') || today();
  const type = params.get('type') || '';
  const accountId = params.get('account') || '';
  const categoryId = params.get('category') || '';
  const [summary, setSummary] = useState<FinanceSummary | null>(null);
  const [transactions, setTransactions] = useState<FinanceTransaction[]>([]);
  const [razorpay, setRazorpay] = useState<RazorpayOverviewResponse | null>(null);
  const [paymentLinks, setPaymentLinks] = useState<ManualPaymentLink[]>([]);
  const [linkFilter, setLinkFilter] = useState<'all' | 'pending' | 'paid'>('all');
  const [createLinkOpen, setCreateLinkOpen] = useState(false);
  const [cancelLinkTarget, setCancelLinkTarget] = useState<ManualPaymentLink | null>(null);
  const [cancellingLink, setCancellingLink] = useState(false);
  const [reconcilingLinkId, setReconcilingLinkId] = useState<string | null>(null);
  const [syncingSettlements, setSyncingSettlements] = useState(false);
  const [forceConfirmingId, setForceConfirmingId] = useState<string | null>(null);
  const [refundTarget, setRefundTarget] = useState<{
    razorpayPaymentId: string;
    customerName: string;
    refundablePaise: number;
  } | null>(null);
  const [accounts, setAccounts] = useState<FinanceAccount[]>([]);
  const [categories, setCategories] = useState<FinanceCategory[]>([]);
  const [events, setEvents] = useState<Event[]>([]);
  const [corporateEvents, setCorporateEvents] = useState<CorporateEvent[]>([]);
  const [loading, setLoading] = useState(true);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [importOpen, setImportOpen] = useState(false);
  const [reconcileOpen, setReconcileOpen] = useState(false);
  const navigate = useNavigate();

  function setFilter(key: string, value: string) {
    const next = new URLSearchParams(params);
    if (value) next.set(key, value); else next.delete(key);
    setParams(next);
  }

  const loadBootstrap = useCallback(() => {
    Promise.all([
      fetchAdmin<{ accounts: FinanceAccount[]; categories: FinanceCategory[] }>('/api/admin/finance/bootstrap'),
      fetchAdmin<{ events: Event[] }>('/api/admin/events'),
      fetchAdmin<{ corporate_events: CorporateEvent[] }>('/api/admin/corporate-events').catch(() => ({ corporate_events: [] })),
    ])
      .then(([bootstrap, eventData, corpData]) => {
        setAccounts(bootstrap.accounts);
        setCategories(bootstrap.categories);
        setEvents(eventData.events);
        setCorporateEvents(corpData.corporate_events);
      })
      .catch(showApiError);
  }, []);

  const refresh = useCallback(() => {
    setLoading(true);
    const query = new URLSearchParams({ date_from: dateFrom, date_to: dateTo });
    if (type) query.set('type', type);
    if (accountId) query.set('account_id', accountId);
    if (categoryId) query.set('category_id', categoryId);
    Promise.all([
      fetchAdmin<FinanceSummary>(`/api/admin/finance/summary?${new URLSearchParams({ date_from: dateFrom, date_to: dateTo })}`),
      fetchAdmin<{ transactions: FinanceTransaction[] }>(`/api/admin/finance/transactions?${query}`),
      fetchAdmin<RazorpayOverviewResponse>('/api/admin/finance/razorpay/overview').catch(() => null),
      fetchAdmin<{ payment_links: ManualPaymentLink[] }>('/api/admin/finance/payment-links').catch(() => null),
    ])
      .then(([summaryData, transactionData, razorpayData, linksData]) => {
        setSummary(summaryData);
        setTransactions(transactionData.transactions);
        if (razorpayData) setRazorpay(razorpayData);
        if (linksData) setPaymentLinks(linksData.payment_links);
      })
      .catch(showApiError)
      .finally(() => setLoading(false));
  }, [accountId, categoryId, dateFrom, dateTo, type]);

  async function confirmCancelPaymentLink() {
    if (!cancelLinkTarget) return;
    setCancellingLink(true);
    try {
      await fetchAdmin(`/api/admin/finance/payment-links/${encodeURIComponent(cancelLinkTarget.id)}/cancel`, {
        method: 'POST',
      });
      toast.success('Payment link cancelled');
      setCancelLinkTarget(null);
      refresh();
    } catch (err) {
      showApiError(err);
    } finally {
      setCancellingLink(false);
    }
  }

  async function reconcilePaymentLink(link: ManualPaymentLink) {
    setReconcilingLinkId(link.id);
    try {
      const res = await fetchAdmin<{ found_payment?: boolean; status?: string; message?: string }>(
        `/api/admin/finance/payment-links/${encodeURIComponent(link.id)}/reconcile`,
        { method: 'POST' },
      );
      if (res.found_payment) {
        toast.success('Payment confirmed and posted to Finance!');
      } else {
        toast.info(res.message || 'No payment received yet.');
      }
      refresh();
    } catch (err) {
      showApiError(err);
    } finally {
      setReconcilingLinkId(null);
    }
  }

  async function syncSettlements() {
    setSyncingSettlements(true);
    try {
      const res = await fetchAdmin<{ synced: number; reconciled: number }>(
        '/api/admin/finance/razorpay/sync-settlements',
        { method: 'POST' },
      );
      toast.success(`Synced ${res.synced} settlement${res.synced === 1 ? '' : 's'} (${res.reconciled} posted to Finance)`);
      refresh();
    } catch (err) {
      showApiError(err);
    } finally {
      setSyncingSettlements(false);
    }
  }

  async function forceConfirmAttentionPayment(paymentId: string) {
    setForceConfirmingId(paymentId);
    try {
      await fetchAdmin(`/api/admin/payments/${encodeURIComponent(paymentId)}/force-confirm`, {
        method: 'POST',
      });
      toast.success('Squeezed in & confirmed! Confirmation email sent.');
      refresh();
    } catch (err) {
      showApiError(err);
    } finally {
      setForceConfirmingId(null);
    }
  }

  useEffect(() => { loadBootstrap(); }, [loadBootstrap]);
  useEffect(() => { refresh(); }, [refresh]);
  useRevalidate(() => { loadBootstrap(); refresh(); });

  const filteredCategories = categories.filter((category) =>
    !type || type === 'transfer' || category.transaction_type === type
  );
  const eventName = useMemo(() => Object.fromEntries(events.map((event) => [event.id, event.name])), [events]);

  function openTransaction(transaction: FinanceTransaction) {
    if (transaction.source === 'registration' && transaction.registration_id) {
      navigate(`/registrations/${transaction.registration_id}`);
    } else if (transaction.source === 'guild' && transaction.guild_member_id) {
      navigate(`/guild/${transaction.guild_member_id}`);
    } else {
      navigate(`/finance/${transaction.id}`);
    }
  }

  const columns: Column<FinanceTransaction>[] = [
    {
      key: 'date',
      header: 'Date',
      render: (row) => new Date(`${row.occurred_on}T00:00:00`).toLocaleDateString('en-IN', { day: 'numeric', month: 'short', year: 'numeric' }),
      sortable: true,
      sortValue: (row) => row.occurred_on,
    },
    {
      key: 'title',
      header: 'Title',
      render: (row) => (
        <div>
          <div className="font-medium">{row.title}</div>
          <div className="text-xs text-muted-foreground">{row.category?.name || 'Internal transfer'}</div>
        </div>
      ),
      sortable: true,
      sortValue: (row) => row.title.toLowerCase(),
    },
    {
      key: 'account',
      header: 'Account',
      render: (row) => row.transaction_type === 'transfer'
        ? `${row.from_account?.name || '—'} → ${row.to_account?.name || '—'}`
        : row.transaction_type === 'income' ? row.to_account?.name || '—' : row.from_account?.name || '—',
    },
    {
      key: 'event',
      header: 'Event',
      render: (row) => row.event?.name || (row.event_id ? eventName[row.event_id] : '') || '—',
    },
    {
      key: 'amount',
      header: 'Amount',
      render: (row) => (
        <span className={row.transaction_type === 'income' ? 'text-emerald-700' : row.transaction_type === 'expense' ? 'text-red-700' : ''}>
          {row.transaction_type === 'income' ? '+' : row.transaction_type === 'expense' ? '−' : ''}{inr(row.amount)}
        </span>
      ),
      sortable: true,
      sortValue: (row) => row.amount,
    },
  ];

  const mobileFields: CardField<FinanceTransaction>[] = [
    { key: 'title', render: (row) => row.title, primary: true },
    {
      key: 'meta',
      render: (row) => `${row.category?.name || 'Transfer'} · ${new Date(`${row.occurred_on}T00:00:00`).toLocaleDateString('en-IN', { day: 'numeric', month: 'short' })}`,
    },
    {
      key: 'account',
      render: (row) => row.transaction_type === 'transfer'
        ? `${row.from_account?.name || '—'} → ${row.to_account?.name || '—'}`
        : row.transaction_type === 'income' ? row.to_account?.name || '—' : row.from_account?.name || '—',
    },
  ];

  const maxMonthly = Math.max(1, ...(summary?.monthly.flatMap((row) => [row.income, row.expenses]) || [1]));
  const totalFundsHeld = useMemo(() => {
    if (typeof summary?.totals.total_funds_held === 'number') {
      return summary.totals.total_funds_held;
    }
    const paise = (summary?.account_balances || []).reduce(
      (sum, account) => sum + Math.round(Number(account.balance || 0) * 100),
      0,
    );
    return paise / 100;
  }, [summary]);
  const visiblePaymentLinks = useMemo(
    () => paymentLinks.filter((l) => linkFilter === 'all' || l.status === linkFilter),
    [paymentLinks, linkFilter],
  );
  const untrackedCount = (summary?.untracked.registrations.length || 0) + (summary?.untracked.guild_members.length || 0);
  const exportQuery = new URLSearchParams({ date_from: dateFrom, date_to: dateTo, limit: '1000' });
  if (type) exportQuery.set('type', type);
  if (accountId) exportQuery.set('account_id', accountId);
  if (categoryId) exportQuery.set('category_id', categoryId);

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-2xl font-semibold">Finance</h1>
          <p className="text-sm text-muted-foreground">Cash movement, account balances, and event profitability.</p>
        </div>
        <div className="flex flex-wrap gap-2">
          <Button variant="outline" onClick={() => setImportOpen(true)}><Upload className="h-4 w-4 mr-1" /> Import</Button>
          <Button variant="outline" onClick={() => setSettingsOpen(true)}><Settings className="h-4 w-4 mr-1" /> Settings</Button>
          {razorpay?.enabled && (
            <Button variant="outline" onClick={() => setCreateLinkOpen(true)}>
              <Link2 className="h-4 w-4 mr-1" /> Payment link
            </Button>
          )}
          <Button asChild><Link to="/finance/new?type=expense"><Plus className="h-4 w-4 mr-1" /> Add transaction</Link></Button>
        </div>
      </div>

      <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
        <MetricCard label="Money in" value={inr(summary?.totals.income ?? 0)} tone="positive" />
        <MetricCard label="Money out" value={inr(summary?.totals.expenses ?? 0)} tone="negative" />
        <MetricCard
          label="Operating surplus"
          value={inr(summary?.totals.surplus ?? 0)}
          tone={(summary?.totals.surplus ?? 0) >= 0 ? 'positive' : 'negative'}
        />
        <MetricCard label="Customer credits owed" value={inr(summary?.totals.outstanding_credits ?? null)} />
      </div>

      {razorpay && razorpay.attention_payments.length > 0 && (
        <div className="rounded-md border border-amber-300 bg-amber-50 p-3 space-y-2.5 text-sm text-amber-950">
          <div className="flex items-center gap-2 font-semibold">
            <AlertTriangle className="h-4 w-4 shrink-0 text-amber-700" />
            <span>
              {razorpay.attention_payments.length} Razorpay payment{razorpay.attention_payments.length === 1 ? '' : 's'} awaiting manual review
            </span>
          </div>
          <div className="space-y-2">
            {razorpay.attention_payments.map((p) => {
              const customer =
                p.registrations?.name
                || p.guild_path_members?.users?.name
                || p.manual_payment_links?.customer_name
                || p.registrations?.phone
                || p.manual_payment_links?.customer_phone
                || 'Customer';
              const item = p.registrations?.events?.name
                || (p.guild_path_members ? `Guild Path (${p.guild_path_members.tier})` : null)
                || p.manual_payment_links?.title
                || 'Booking';
              const detailLink = p.registrations
                ? `/registrations/${p.registrations.id}`
                : p.guild_path_members
                  ? `/guild/${p.guild_path_members.id}`
                  : null;
              const payRefundable = Math.max(0, p.amount_paise - (p.amount_refunded_paise || 0));
              return (
                <div key={p.id} className="flex flex-wrap items-center justify-between gap-2 rounded border border-amber-200 bg-white/80 p-2.5 text-xs">
                  <div className="min-w-0">
                    <div className="font-medium text-foreground">
                      {customer} · {item} · <strong>{formatPaise(p.amount_paise)}</strong>
                    </div>
                    <div className="text-muted-foreground">
                      {p.attention_reason === 'late_auth_sold_out'
                        ? 'Paid after hold expired on a sold-out event'
                        : p.attention_reason || 'Needs review'}
                      {' · '}
                      <span className="font-mono">{p.razorpay_payment_id}</span>
                    </div>
                  </div>
                  <div className="flex flex-wrap items-center gap-1.5">
                    {detailLink && (
                      <Button size="sm" variant="ghost" asChild>
                        <Link to={detailLink}>View</Link>
                      </Button>
                    )}
                    <Button
                      size="sm"
                      onClick={() => forceConfirmAttentionPayment(p.razorpay_payment_id)}
                      disabled={forceConfirmingId === p.razorpay_payment_id}
                    >
                      <Check className="h-3.5 w-3.5 mr-1" />
                      {forceConfirmingId === p.razorpay_payment_id ? 'Confirming…' : 'Squeeze in & Confirm'}
                    </Button>
                    {payRefundable > 0 && (
                      <Button
                        size="sm"
                        variant="destructive"
                        onClick={() => setRefundTarget({
                          razorpayPaymentId: p.razorpay_payment_id,
                          customerName: customer,
                          refundablePaise: payRefundable,
                        })}
                      >
                        <RotateCcw className="h-3.5 w-3.5 mr-1" />
                        Refund
                      </Button>
                    )}
                  </div>
                </div>
              );
            })}
          </div>
        </div>
      )}

      {razorpay && razorpay.disputes.some((d) => !['won', 'closed', 'lost'].includes(d.status)) && (
        <div className="rounded-md border border-red-300 bg-red-50 p-3 space-y-1.5 text-sm text-red-950">
          <div className="flex items-center gap-2 font-semibold">
            <ShieldAlert className="h-4 w-4 shrink-0 text-red-700" />
            <span>Action required: open Razorpay chargeback / dispute</span>
          </div>
          <p className="text-xs text-red-900">
            Submit evidence in the Razorpay Dashboard before the respond-by deadline to avoid automatic debit.
          </p>
        </div>
      )}

      {untrackedCount > 0 && (
        <div className="flex flex-wrap items-center justify-between gap-3 rounded-md border border-amber-300 bg-amber-50 p-3 text-sm text-amber-950">
          <div>
            <strong>{untrackedCount} paid legacy record{untrackedCount === 1 ? '' : 's'}</strong> need review during cutover:
            {' '}{summary?.untracked.registrations.length || 0} registrations and {summary?.untracked.guild_members.length || 0} memberships.
            They are not included in Finance totals yet.
          </div>
          <Button size="sm" variant="outline" onClick={() => setReconcileOpen(true)}>
            Reconcile
          </Button>
        </div>
      )}

      <section>
        <div className="flex flex-wrap gap-2">
          <Input type="date" className="w-40" value={dateFrom} onChange={(event) => setFilter('date_from', event.target.value)} aria-label="From date" />
          <Input type="date" className="w-40" value={dateTo} onChange={(event) => setFilter('date_to', event.target.value)} aria-label="To date" />
          <Select value={type || 'all'} onValueChange={(value) => {
            setFilter('type', value === 'all' ? '' : value);
            setFilter('category', '');
          }}>
            <SelectTrigger className="w-40"><SelectValue /></SelectTrigger>
            <SelectContent>
              <SelectItem value="all">All types</SelectItem>
              <SelectItem value="income">Income</SelectItem>
              <SelectItem value="expense">Expenses</SelectItem>
              <SelectItem value="transfer">Transfers</SelectItem>
            </SelectContent>
          </Select>
          <Select value={accountId || 'all'} onValueChange={(value) => setFilter('account', value === 'all' ? '' : value)}>
            <SelectTrigger className="w-48"><SelectValue placeholder="All accounts" /></SelectTrigger>
            <SelectContent>
              <SelectItem value="all">All accounts</SelectItem>
              {accounts.map((account) => <SelectItem key={account.id} value={account.id}>{account.name}</SelectItem>)}
            </SelectContent>
          </Select>
          <Select value={categoryId || 'all'} onValueChange={(value) => setFilter('category', value === 'all' ? '' : value)} disabled={type === 'transfer'}>
            <SelectTrigger className="w-48"><SelectValue placeholder="All categories" /></SelectTrigger>
            <SelectContent>
              <SelectItem value="all">All categories</SelectItem>
              {filteredCategories.map((category) => <SelectItem key={category.id} value={category.id}>{category.name}</SelectItem>)}
            </SelectContent>
          </Select>
          <Button variant="outline" asChild>
            <a href={`${API_BASE}/api/admin/finance/export?${exportQuery}`}><Download className="h-4 w-4 mr-1" /> Export</a>
          </Button>
        </div>
      </section>

      <div className="grid gap-4 xl:grid-cols-3">
        <Card>
          <CardHeader><CardTitle className="text-base flex items-center gap-2"><WalletCards className="h-4 w-4" /> Funds held</CardTitle></CardHeader>
          <CardContent className="space-y-2">
            {(summary?.account_balances || []).map((account) => (
              <div key={account.id} className="flex items-center justify-between gap-2 text-sm">
                <div className="min-w-0">
                  <div className="flex items-center gap-1.5">
                    <span className="truncate">{account.name}</span>
                    {account.system_role === 'primary_bank' && (
                      <span className="rounded-full bg-emerald-100 text-emerald-800 px-1.5 py-0.5 text-[10px] font-medium shrink-0">
                        Bank
                      </span>
                    )}
                  </div>
                  {account.system_role === 'razorpay_clearing' && (
                    <div className="text-[11px] text-muted-foreground">Awaiting bank settlement</div>
                  )}
                </div>
                <span className={`shrink-0 ${account.balance < 0 ? 'text-red-700' : 'font-medium'}`}>{inr(account.balance)}</span>
              </div>
            ))}
            {!summary?.account_balances.length && <div className="text-sm text-muted-foreground">No accounts yet.</div>}
            {summary && summary.account_balances.length > 0 && (
              <div className="flex items-center justify-between gap-2 border-t pt-2 mt-2 text-sm font-semibold">
                <span>Total</span>
                <span className={totalFundsHeld < 0 ? 'text-red-700' : ''}>{inr(totalFundsHeld)}</span>
              </div>
            )}
          </CardContent>
        </Card>

        <Card>
          <CardHeader><CardTitle className="text-base">Spend by category</CardTitle></CardHeader>
          <CardContent className="space-y-2">
            {(summary?.category_spend || []).slice(0, 8).map((row) => (
              <div key={row.category} className="flex items-center justify-between text-sm">
                <span>{row.category}</span><span>{inr(row.amount)}</span>
              </div>
            ))}
            {!summary?.category_spend.length && <div className="text-sm text-muted-foreground">No expenses in this period.</div>}
          </CardContent>
        </Card>

        <Card>
          <CardHeader><CardTitle className="text-base">Monthly movement</CardTitle></CardHeader>
          <CardContent className="space-y-3">
            {(summary?.monthly || []).slice(-6).map((row) => (
              <div key={row.month}>
                <div className="text-xs text-muted-foreground mb-1">{row.month}</div>
                <div className="space-y-1">
                  <div className="h-2 rounded bg-emerald-100 overflow-hidden">
                    <div className="h-full bg-emerald-500" style={{ width: `${row.income / maxMonthly * 100}%` }} />
                  </div>
                  <div className="h-2 rounded bg-red-100 overflow-hidden">
                    <div className="h-full bg-red-400" style={{ width: `${row.expenses / maxMonthly * 100}%` }} />
                  </div>
                </div>
              </div>
            ))}
            {!summary?.monthly.length && <div className="text-sm text-muted-foreground">No movement in this period.</div>}
          </CardContent>
        </Card>
      </div>

      {summary && summary.event_profit.length > 0 && (
        <Card>
          <CardHeader><CardTitle className="text-base">Event profitability</CardTitle></CardHeader>
          <CardContent className="overflow-x-auto">
            <table className="w-full text-sm">
              <thead className="text-left text-muted-foreground">
                <tr><th className="pb-2">Event</th><th className="pb-2 text-right">Income</th><th className="pb-2 text-right">Expenses</th><th className="pb-2 text-right">Surplus</th></tr>
              </thead>
              <tbody>
                {summary.event_profit.slice(0, 12).map((event) => (
                  <tr key={event.event_id} className="border-t">
                    <td className="py-2">{event.event_name}</td>
                    <td className="py-2 text-right">{inr(event.income)}</td>
                    <td className="py-2 text-right">{inr(event.expenses)}</td>
                    <td className={`py-2 text-right font-medium ${event.surplus < 0 ? 'text-red-700' : 'text-emerald-700'}`}>{inr(event.surplus)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </CardContent>
        </Card>
      )}

      {(razorpay?.enabled || paymentLinks.length > 0) && (
        <Card>
          <CardHeader className="flex flex-row flex-wrap items-center justify-between gap-2 space-y-0">
            <div className="flex flex-wrap items-center gap-2">
              <CardTitle className="text-base flex items-center gap-2">
                <Link2 className="h-4 w-4" />
                Payment links
              </CardTitle>
              <div className="flex items-center gap-1">
                {(['all', 'pending', 'paid'] as const).map((tab) => (
                  <button
                    key={tab}
                    type="button"
                    onClick={() => setLinkFilter(tab)}
                    className={`rounded-full px-2.5 py-0.5 text-xs font-medium capitalize transition-colors ${
                      linkFilter === tab
                        ? 'bg-primary text-primary-foreground'
                        : 'bg-muted text-muted-foreground hover:text-foreground'
                    }`}
                  >
                    {tab === 'all' ? `All (${paymentLinks.length})` : tab}
                  </button>
                ))}
              </div>
            </div>
            {razorpay?.enabled && (
              <Button size="sm" onClick={() => setCreateLinkOpen(true)}>
                <Plus className="h-3.5 w-3.5 mr-1" /> New link
              </Button>
            )}
          </CardHeader>
          <CardContent className="space-y-2.5">
            {visiblePaymentLinks.length === 0 ? (
              <div className="text-sm text-muted-foreground">
                {paymentLinks.length === 0
                  ? 'Create a Razorpay payment link to collect corporate payments, game purchases, or any ad-hoc amount — income posts automatically to Finance when paid.'
                  : `No ${linkFilter} payment links.`}
              </div>
            ) : (
              <div className="space-y-2">
                {visiblePaymentLinks.slice(0, 20).map((link) => {
                  const pay = link.payment;
                  const refundablePaise = pay && (pay.status === 'captured' || pay.status === 'refunded')
                    ? Math.max(0, pay.amount_paise - (pay.amount_refunded_paise || 0))
                    : 0;
                  const badgeClass =
                    link.refund_status === 'full_refund'
                      ? 'bg-purple-100 text-purple-800'
                      : link.refund_status === 'partial_refund' || link.refund_status === 'refund_pending'
                        ? 'bg-amber-100 text-amber-800'
                        : link.status === 'paid'
                          ? 'bg-emerald-100 text-emerald-800'
                          : link.status === 'pending'
                            ? 'bg-amber-100 text-amber-800'
                            : 'bg-muted text-muted-foreground';
                  const badgeLabel =
                    link.refund_status === 'full_refund'
                      ? 'Refunded'
                      : link.refund_status === 'partial_refund'
                        ? 'Partial refund'
                        : link.refund_status === 'refund_pending'
                          ? 'Refund pending'
                          : link.status === 'paid'
                            ? 'Paid'
                            : link.status === 'pending'
                              ? 'Awaiting payment'
                              : link.status === 'expired'
                                ? 'Expired'
                                : 'Cancelled';

                  return (
                    <div key={link.id} className="rounded-md border p-3 flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between">
                      <div className="min-w-0 space-y-0.5">
                        <div className="flex flex-wrap items-center gap-2">
                          <span className="font-medium text-sm">{link.title}</span>
                          <span className="font-semibold text-sm">{formatPaise(link.amount_paise)}</span>
                          <span className={`rounded-full px-2 py-0.5 text-[11px] font-medium ${badgeClass}`}>
                            {badgeLabel}
                          </span>
                        </div>
                        <div className="text-xs text-muted-foreground flex flex-wrap items-center gap-x-2 gap-y-0.5">
                          <span>{link.category?.name || 'Income'}</span>
                          {(link.customer_name || link.customer_phone) && (
                            <span>· {[link.customer_name, link.customer_phone].filter(Boolean).join(' ')}</span>
                          )}
                          {link.corporate_event && (
                            <span>· {link.corporate_event.company_name}</span>
                          )}
                          {link.event && (
                            <span>· {link.event.name}</span>
                          )}
                          {link.status === 'pending' && (
                            <span>
                              · {link.expires_at
                                ? `Expires ${new Date(link.expires_at).toLocaleDateString('en-IN', { day: 'numeric', month: 'short' })}`
                                : 'No expiry'}
                            </span>
                          )}
                          {link.status === 'paid' && link.paid_at && (
                            <span>
                              · Paid {new Date(link.paid_at).toLocaleDateString('en-IN', { day: 'numeric', month: 'short' })}
                              {pay?.method ? ` via ${pay.method.toUpperCase()}` : ''}
                              {pay?.acquirer_rrn ? ` · RRN ${pay.acquirer_rrn}` : ''}
                            </span>
                          )}
                        </div>
                      </div>

                      <div className="flex flex-wrap items-center gap-1.5 shrink-0">
                        {link.status === 'pending' && link.razorpay_payment_link_url && (
                          <>
                            <Button
                              size="sm"
                              variant="outline"
                              onClick={() => {
                                navigator.clipboard?.writeText(link.razorpay_payment_link_url!)
                                  .then(() => toast.success('Payment link copied'))
                                  .catch(() => toast.error('Could not copy link'));
                              }}
                            >
                              <Copy className="h-3.5 w-3.5 mr-1" /> Copy
                            </Button>
                            <Button size="sm" variant="outline" asChild>
                              <a href={buildWhatsAppShareUrl(link)} target="_blank" rel="noreferrer">
                                <MessageCircle className="h-3.5 w-3.5 mr-1 text-emerald-600" /> WhatsApp
                              </a>
                            </Button>
                            <Button
                              size="sm"
                              variant="ghost"
                              onClick={() => reconcilePaymentLink(link)}
                              disabled={reconcilingLinkId === link.id}
                              title="Check Razorpay status"
                            >
                              <RefreshCw className={`h-3.5 w-3.5 mr-1 ${reconcilingLinkId === link.id ? 'animate-spin' : ''}`} />
                              Check
                            </Button>
                            <Button
                              size="sm"
                              variant="ghost"
                              className="text-red-700 hover:text-red-800 hover:bg-red-50"
                              onClick={() => setCancelLinkTarget(link)}
                            >
                              <XCircle className="h-3.5 w-3.5 mr-1" /> Cancel
                            </Button>
                          </>
                        )}
                        {link.status === 'paid' && (
                          <>
                            {link.finance_transaction_id && (
                              <Button size="sm" variant="outline" asChild>
                                <Link to={`/finance/${link.finance_transaction_id}`}>Ledger entry</Link>
                              </Button>
                            )}
                            {pay && refundablePaise > 0 && (
                              <Button
                                size="sm"
                                variant="outline"
                                className="text-red-700 hover:text-red-800"
                                onClick={() => setRefundTarget({
                                  razorpayPaymentId: pay.razorpay_payment_id,
                                  customerName: link.customer_name || link.title,
                                  refundablePaise,
                                })}
                              >
                                <RotateCcw className="h-3.5 w-3.5 mr-1" /> Refund
                              </Button>
                            )}
                          </>
                        )}
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
          </CardContent>
        </Card>
      )}

      {razorpay && (razorpay.enabled || razorpay.settlements.length > 0 || razorpay.disputes.length > 0) && (
        <Card>
          <CardHeader className="flex flex-row flex-wrap items-center justify-between gap-2 space-y-0">
            <div className="flex items-center gap-2">
              <CardTitle className="text-base">Razorpay settlements &amp; disputes</CardTitle>
              <span
                className={`rounded-full px-2 py-0.5 text-[11px] font-medium ${
                  razorpay.enabled && razorpay.key_mode === 'live'
                    ? 'bg-emerald-100 text-emerald-800'
                    : razorpay.enabled
                      ? 'bg-amber-100 text-amber-800'
                      : 'bg-muted text-muted-foreground'
                }`}
              >
                {razorpay.enabled ? (razorpay.key_mode === 'live' ? 'Live' : 'Test mode') : 'Paused'}
              </span>
            </div>
            {razorpay.enabled && (
              <Button size="sm" variant="outline" onClick={syncSettlements} disabled={syncingSettlements}>
                <RefreshCw className={`h-3.5 w-3.5 mr-1 ${syncingSettlements ? 'animate-spin' : ''}`} />
                {syncingSettlements ? 'Syncing…' : 'Sync settlements'}
              </Button>
            )}
          </CardHeader>
          <CardContent className="space-y-4">
            {!razorpay.bank_account && (
              <div className="flex flex-wrap items-center justify-between gap-2 rounded-md border border-amber-300 bg-amber-50 p-2.5 text-xs text-amber-950">
                <span>
                  Choose BGC&apos;s bank account as the <strong>Settlement bank</strong> in Finance settings so Razorpay payouts automatically transfer into it.
                </span>
                <Button size="sm" variant="outline" onClick={() => setSettingsOpen(true)}>
                  Open settings
                </Button>
              </div>
            )}

            {razorpay.settlements.length === 0 ? (
              <div className="text-sm text-muted-foreground">
                No Razorpay bank settlements recorded yet. Settlements sync automatically via webhook and can be pulled on demand above.
              </div>
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full text-sm">
                  <thead className="text-left text-muted-foreground">
                    <tr>
                      <th className="pb-2">Settled</th>
                      <th className="pb-2">Bank UTR</th>
                      <th className="pb-2 text-right">Fees + GST</th>
                      <th className="pb-2 text-right">Net to Bank</th>
                      <th className="pb-2 text-right">Ledger</th>
                    </tr>
                  </thead>
                  <tbody>
                    {razorpay.settlements.slice(0, 15).map((s) => (
                      <tr key={s.id} className="border-t">
                        <td className="py-2 whitespace-nowrap">
                          {s.settled_at
                            ? new Date(s.settled_at).toLocaleDateString('en-IN', { day: 'numeric', month: 'short', year: 'numeric' })
                            : '—'}
                        </td>
                        <td className="py-2 font-mono text-xs">
                          {s.utr ? (
                            <span className="inline-flex items-center gap-1">
                              {s.utr}
                              <button
                                type="button"
                                className="text-muted-foreground hover:text-foreground"
                                title="Copy UTR"
                                onClick={() => {
                                  navigator.clipboard?.writeText(s.utr!).then(() => toast.success('UTR copied'));
                                }}
                              >
                                <Copy className="h-3 w-3" />
                              </button>
                            </span>
                          ) : '—'}
                        </td>
                        <td className="py-2 text-right text-red-700">
                          {s.fee_paise + s.tax_paise > 0 ? `−${formatPaise(s.fee_paise + s.tax_paise)}` : '₹0'}
                        </td>
                        <td className="py-2 text-right font-medium text-emerald-700">
                          {formatPaise(s.net_paise)}
                        </td>
                        <td className="py-2 text-right">
                          <span
                            className={`rounded-full px-2 py-0.5 text-[11px] font-medium ${
                              s.reconciled_at
                                ? 'bg-emerald-100 text-emerald-800'
                                : 'bg-amber-100 text-amber-800'
                            }`}
                          >
                            {s.reconciled_at ? 'Reconciled' : 'Pending'}
                          </span>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}

            {razorpay.disputes.length > 0 && (
              <div className="border-t pt-3 space-y-2">
                <div className="text-sm font-medium">Disputes &amp; Chargebacks</div>
                <div className="space-y-2">
                  {razorpay.disputes.map((d) => (
                    <div key={d.id} className="flex flex-wrap items-center justify-between gap-2 rounded border p-2.5 text-xs">
                      <div>
                        <div className="font-medium">
                          {formatPaise(d.amount_paise)} · <span className="font-mono">{d.razorpay_dispute_id}</span>
                          {d.registrations?.name ? ` · ${d.registrations.name}` : ''}
                        </div>
                        <div className="text-muted-foreground">
                          {d.phase || 'Dispute'} {d.reason_code ? `(${d.reason_code})` : ''}
                          {d.respond_by ? ` · Respond by ${new Date(d.respond_by).toLocaleDateString('en-IN')}` : ''}
                        </div>
                      </div>
                      <div className="flex items-center gap-2">
                        <span className="rounded-full bg-muted px-2 py-0.5 capitalize font-medium">{d.status.replace(/_/g, ' ')}</span>
                        <a
                          href={`https://dashboard.razorpay.com/app/disputes/${encodeURIComponent(d.razorpay_dispute_id)}`}
                          target="_blank"
                          rel="noreferrer"
                          className="inline-flex items-center gap-1 underline text-primary"
                        >
                          Dashboard <ExternalLink className="h-3 w-3" />
                        </a>
                      </div>
                    </div>
                  ))}
                </div>
              </div>
            )}
          </CardContent>
        </Card>
      )}

      <section>
        <div className="flex flex-wrap items-center justify-between gap-2 mb-3">
          <h2 className="text-lg font-medium">Transactions</h2>
          <div className="flex flex-wrap gap-2">
            <Button variant="outline" size="sm" asChild><Link to="/finance/new?type=income"><ArrowDownCircle className="h-4 w-4 mr-1" /> Income</Link></Button>
            <Button variant="outline" size="sm" asChild><Link to="/finance/new?type=expense"><ArrowUpCircle className="h-4 w-4 mr-1" /> Expense</Link></Button>
            <Button variant="outline" size="sm" asChild><Link to="/finance/new?type=transfer"><ArrowRightLeft className="h-4 w-4 mr-1" /> Transfer</Link></Button>
          </div>
        </div>
        {loading ? <p>Loading…</p> : (
          <>
            <div className="md:hidden">
              <MobileCardList
                rows={transactions}
                fields={mobileFields}
                rowKey={(row) => row.id}
                onRowClick={openTransaction}
                emptyMessage="No transactions match these filters."
                trailing={(row) => (
                  <span className={row.transaction_type === 'income' ? 'text-emerald-700 font-medium' : row.transaction_type === 'expense' ? 'text-red-700 font-medium' : 'font-medium'}>
                    {row.transaction_type === 'income' ? '+' : row.transaction_type === 'expense' ? '−' : ''}{inr(row.amount)}
                  </span>
                )}
              />
            </div>
            <div className="hidden md:block">
              <DataTable rows={transactions} columns={columns} rowKey={(row) => row.id} onRowClick={openTransaction} emptyMessage="No transactions match these filters." />
            </div>
          </>
        )}
      </section>

      <FinanceSettingsDialog
        open={settingsOpen}
        accounts={accounts}
        categories={categories}
        onClose={() => setSettingsOpen(false)}
        onChanged={() => { loadBootstrap(); refresh(); }}
      />
      <FinanceImportDialog
        open={importOpen}
        categories={categories}
        onClose={() => setImportOpen(false)}
        onImported={() => { loadBootstrap(); refresh(); }}
      />
      {summary && (
        <FinanceReconcileDialog
          open={reconcileOpen}
          accounts={accounts}
          untracked={summary.untracked}
          onClose={() => setReconcileOpen(false)}
          onReconciled={() => { loadBootstrap(); refresh(); }}
        />
      )}
      {refundTarget && (
        <RazorpayRefundDialog
          open
          razorpayPaymentId={refundTarget.razorpayPaymentId}
          customerName={refundTarget.customerName}
          refundablePaise={refundTarget.refundablePaise}
          onClose={() => setRefundTarget(null)}
          onRefunded={refresh}
        />
      )}
      <ManualPaymentLinkDialog
        open={createLinkOpen}
        categories={categories}
        events={events}
        corporateEvents={corporateEvents}
        onClose={() => setCreateLinkOpen(false)}
        onCreated={refresh}
      />
      <Dialog open={Boolean(cancelLinkTarget)} onOpenChange={(next) => { if (!next && !cancellingLink) setCancelLinkTarget(null); }}>
        <DialogContent className="sm:max-w-md">
          <DialogHeader>
            <DialogTitle>Cancel payment link?</DialogTitle>
            <DialogDescription>
              This deactivates <strong>{cancelLinkTarget?.title}</strong> ({cancelLinkTarget ? formatPaise(cancelLinkTarget.amount_paise) : ''}) on Razorpay so nobody can pay through it.
            </DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <Button variant="outline" onClick={() => setCancelLinkTarget(null)} disabled={cancellingLink}>
              Keep active
            </Button>
            <Button variant="destructive" onClick={confirmCancelPaymentLink} disabled={cancellingLink}>
              {cancellingLink ? 'Cancelling…' : 'Cancel link'}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}
