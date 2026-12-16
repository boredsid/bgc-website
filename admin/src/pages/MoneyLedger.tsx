import { useCallback, useEffect, useMemo, useState } from 'react';
import { Link, useNavigate, useSearchParams } from 'react-router-dom';
import { Search } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { PageHeader, StatusChip } from '@/components/fr';
import { FinanceImportDialog } from '@/components/FinanceImportDialog';
import { fetchAdmin, showApiError } from '@/lib/api';
import { formatInr } from '@/lib/currency';
import { useRevalidate } from '@/lib/revalidate';
import type {
  FinanceAccount,
  FinanceCategory,
  FinanceTransaction,
} from '@/lib/types';

const API_BASE = (import.meta.env.VITE_API_BASE as string | undefined) ?? '';

function firstDayOfMonth(): string {
  const now = new Date();
  return `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-01`;
}

function todayYmd(): string {
  return new Date().toLocaleDateString('en-CA');
}

function shortDate(ymd: string): string {
  const d = new Date(`${ymd.slice(0, 10)}T00:00:00+05:30`);
  if (Number.isNaN(d.getTime())) return ymd;
  return d.toLocaleDateString('en-IN', { day: 'numeric', month: 'short', timeZone: 'Asia/Kolkata' });
}

export default function MoneyLedger() {
  const navigate = useNavigate();
  const [params, setParams] = useSearchParams();
  const dateFrom = params.get('date_from') || firstDayOfMonth();
  const dateTo = params.get('date_to') || todayYmd();
  const type = params.get('type') || '';
  const accountId = params.get('account') || '';
  const categoryId = params.get('category') || '';

  const [q, setQ] = useState('');
  const [transactions, setTransactions] = useState<FinanceTransaction[]>([]);
  const [accounts, setAccounts] = useState<FinanceAccount[]>([]);
  const [categories, setCategories] = useState<FinanceCategory[]>([]);
  const [loading, setLoading] = useState(true);
  const [importOpen, setImportOpen] = useState(false);

  function setFilter(key: string, value: string) {
    const next = new URLSearchParams(params);
    if (value) next.set(key, value);
    else next.delete(key);
    setParams(next);
  }

  const loadBootstrap = useCallback(() => {
    fetchAdmin<{ accounts: FinanceAccount[]; categories: FinanceCategory[] }>('/api/admin/finance/bootstrap')
      .then((boot) => {
        setAccounts(boot.accounts);
        setCategories(boot.categories);
      })
      .catch(showApiError);
  }, []);

  const refresh = useCallback(() => {
    setLoading(true);
    const qs = new URLSearchParams({ date_from: dateFrom, date_to: dateTo, include_voided: 'true' });
    if (type) qs.set('type', type);
    if (accountId) qs.set('account_id', accountId);
    if (categoryId) qs.set('category_id', categoryId);
    fetchAdmin<{ transactions: FinanceTransaction[] }>(`/api/admin/finance/transactions?${qs}`)
      .then((r) => setTransactions(r.transactions ?? []))
      .catch(showApiError)
      .finally(() => setLoading(false));
  }, [dateFrom, dateTo, type, accountId, categoryId]);

  useEffect(() => { loadBootstrap(); }, [loadBootstrap]);
  useEffect(() => { refresh(); }, [refresh]);
  useRevalidate(() => { loadBootstrap(); refresh(); });

  const visibleTransactions = useMemo(() => {
    const term = q.trim().toLowerCase();
    if (!term) return transactions;
    return transactions.filter((t) =>
      t.title.toLowerCase().includes(term)
      || (t.category?.name || '').toLowerCase().includes(term)
      || (t.from_account?.name || '').toLowerCase().includes(term)
      || (t.to_account?.name || '').toLowerCase().includes(term)
      || (t.notes || '').toLowerCase().includes(term),
    );
  }, [transactions, q]);

  const totals = useMemo(() => {
    let income = 0;
    let expenses = 0;
    let transfers = 0;
    for (const t of visibleTransactions) {
      if (t.voided_at) continue;
      if (t.transaction_type === 'income') income += t.amount;
      else if (t.transaction_type === 'expense') expenses += t.amount;
      else if (t.transaction_type === 'transfer') transfers += t.amount;
    }
    return { income, expenses, transfers };
  }, [visibleTransactions]);

  function openTxn(t: FinanceTransaction) {
    if (t.source === 'registration' && t.registration_id) {
      navigate(`/bookings/${t.registration_id}`);
    } else if (t.source === 'guild' && t.guild_member_id) {
      navigate(`/people/guild/${t.guild_member_id}`);
    } else {
      navigate(`/money/ledger/${t.id}`);
    }
  }

  function accountLabel(t: FinanceTransaction): string {
    if (t.transaction_type === 'transfer') {
      return `${t.from_account?.name || '—'} → ${t.to_account?.name || '—'}`;
    }
    if (t.transaction_type === 'income') return t.to_account?.name || '—';
    return t.from_account?.name || '—';
  }

  const exportQs = new URLSearchParams({ date_from: dateFrom, date_to: dateTo });
  if (type) exportQs.set('type', type);
  if (accountId) exportQs.set('account_id', accountId);
  if (categoryId) exportQs.set('category_id', categoryId);

  return (
    <div className="space-y-5">
      <PageHeader
        section="Money"
        backTo="/money"
        backLabel="Money"
        title="Ledger"
        actions={
          <>
            <Button variant="outline" size="sm" onClick={() => setImportOpen(true)}>
              Import bank statement
            </Button>
            <Button
              variant="outline"
              size="sm"
              className="hidden sm:inline-flex"
              onClick={() => {
                window.location.href = `${API_BASE}/api/admin/finance/export?${exportQs}`;
              }}
            >
              Export
            </Button>
            <Button size="sm" asChild>
              <Link to="/money/ledger/new">Record money</Link>
            </Button>
          </>
        }
      />

      {/* Filter bar */}
      <div className="flex flex-wrap items-center gap-2.5">
        <div className="relative w-full sm:w-[240px]">
          <Search className="w-4 h-4 text-[#5E574C] absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
          <Input
            type="search"
            value={q}
            onChange={(e) => setQ(e.target.value)}
            placeholder="Search the ledger"
            aria-label="Search the ledger"
            className="pl-9 h-10 bg-white border-[#CDBFA9]"
          />
        </div>
        <Input
          type="date"
          value={dateFrom}
          onChange={(e) => setFilter('date_from', e.target.value)}
          aria-label="From date"
          className="w-[145px] h-10 bg-white border-[#CDBFA9]"
        />
        <Input
          type="date"
          value={dateTo}
          onChange={(e) => setFilter('date_to', e.target.value)}
          aria-label="To date"
          className="w-[145px] h-10 bg-white border-[#CDBFA9]"
        />
        <Select value={accountId || 'all'} onValueChange={(v) => setFilter('account', v === 'all' ? '' : v)}>
          <SelectTrigger className="w-[160px] h-10 bg-white border-[#CDBFA9]">
            <SelectValue placeholder="All accounts" />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value="all">All accounts</SelectItem>
            {accounts.map((a) => <SelectItem key={a.id} value={a.id}>{a.name}</SelectItem>)}
          </SelectContent>
        </Select>
        <Select value={categoryId || 'all'} onValueChange={(v) => setFilter('category', v === 'all' ? '' : v)}>
          <SelectTrigger className="w-[165px] h-10 bg-white border-[#CDBFA9]">
            <SelectValue placeholder="All categories" />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value="all">All categories</SelectItem>
            {categories.map((c) => <SelectItem key={c.id} value={c.id}>{c.name}</SelectItem>)}
          </SelectContent>
        </Select>
        <Select value={type || 'all'} onValueChange={(v) => setFilter('type', v === 'all' ? '' : v)}>
          <SelectTrigger className="w-[145px] h-10 bg-white border-[#CDBFA9]">
            <SelectValue placeholder="In and out" />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value="all">In and out</SelectItem>
            <SelectItem value="income">Money in</SelectItem>
            <SelectItem value="expense">Money out</SelectItem>
            <SelectItem value="transfer">Moves</SelectItem>
          </SelectContent>
        </Select>
      </div>

      {/* Summary bar */}
      <div className="flex flex-wrap items-center justify-between gap-3 text-sm">
        <div className="flex flex-wrap items-center gap-5">
          <span>
            <span className="text-[#5E574C] mr-1.5">In</span>
            <strong className="sg font-bold text-[#1A1A1A] tabular-nums">{formatInr(totals.income)}</strong>
          </span>
          <span>
            <span className="text-[#5E574C] mr-1.5">Out</span>
            <strong className="sg font-bold text-[#1A1A1A] tabular-nums">{formatInr(totals.expenses)}</strong>
          </span>
          <span>
            <span className="text-[#5E574C] mr-1.5">Moved between accounts</span>
            <strong className="sg font-bold text-[#1A1A1A] tabular-nums">{formatInr(totals.transfers)}</strong>
          </span>
        </div>
        <span className="text-xs text-[#5E574C]">
          Ticket and Guild income is added by itself when a payment comes in.
        </span>
      </div>

      {loading ? (
        <div className="fr-card p-6 text-sm text-[#5E574C]">Loading ledger…</div>
      ) : visibleTransactions.length === 0 ? (
        <div className="fr-card p-8 text-center space-y-1">
          <div className="font-semibold text-[#1A1A1A]">No entries in this date range</div>
          <p className="text-sm text-[#5E574C]">Widen the dates or tap &ldquo;Record money&rdquo; to add an entry.</p>
        </div>
      ) : (
        <>
          {/* Mobile rows */}
          <div className="md:hidden fr-card overflow-hidden">
            {visibleTransactions.map((t) => {
              const prefix = t.transaction_type === 'income' ? '+' : t.transaction_type === 'expense' ? '−' : '';
              return (
                <button
                  key={t.id}
                  type="button"
                  onClick={() => openTxn(t)}
                  className={`fr-row w-full justify-between text-left hover:bg-[#FBF7F1] ${t.voided_at ? 'opacity-60' : ''}`}
                >
                  <div className="min-w-0 flex-1">
                    <div className="font-semibold text-[#1A1A1A] truncate flex items-center gap-1.5">
                      <span className={t.voided_at ? 'line-through' : ''}>{t.title}</span>
                      {t.voided_at && <StatusChip tone="draft" className="text-[11px]">Voided</StatusChip>}
                    </div>
                    <div className="text-xs text-[#5E574C] truncate">
                      {shortDate(t.occurred_on)} · {t.transaction_type === 'transfer' ? 'Transfer' : (t.category?.name || '—')} · {accountLabel(t)}
                    </div>
                  </div>
                  <div className={`sg font-bold tabular-nums shrink-0 ${t.transaction_type === 'transfer' ? 'text-[#5E574C]' : 'text-[#1A1A1A]'}`}>
                    {prefix}{formatInr(t.amount)}
                  </div>
                </button>
              );
            })}
          </div>

          {/* Desktop table */}
          <div className="hidden md:block fr-card overflow-hidden">
            <table className="fr-tbl">
              <thead>
                <tr>
                  <th className="w-[11%]">Date</th>
                  <th className="w-[37%]">What</th>
                  <th className="w-[18%]">Category</th>
                  <th className="w-[20%]">Account</th>
                  <th className="w-[14%] text-right">Amount</th>
                </tr>
              </thead>
              <tbody>
                {visibleTransactions.map((t) => {
                  const prefix = t.transaction_type === 'income' ? '+' : t.transaction_type === 'expense' ? '−' : '';
                  return (
                    <tr
                      key={t.id}
                      onClick={() => openTxn(t)}
                      className={`cursor-pointer hover:bg-[#FBF7F1] ${t.voided_at ? 'opacity-60' : ''}`}
                    >
                      <td className="text-sm text-[#5E574C] whitespace-nowrap">{shortDate(t.occurred_on)}</td>
                      <td>
                        <div className="flex items-center gap-2">
                          <span className={`font-semibold text-[#1A1A1A] ${t.voided_at ? 'line-through' : ''}`}>
                            {t.title}
                          </span>
                          {t.voided_at && <StatusChip tone="draft" className="text-[11px]">Voided</StatusChip>}
                        </div>
                      </td>
                      <td className="text-sm text-[#3B362F]">
                        {t.transaction_type === 'transfer' ? 'Transfer' : (t.category?.name || '—')}
                      </td>
                      <td className="text-sm text-[#5E574C]">{accountLabel(t)}</td>
                      <td className={`sg font-bold text-right tabular-nums ${t.transaction_type === 'transfer' ? 'text-[#5E574C]' : 'text-[#1A1A1A]'}`}>
                        {prefix}{formatInr(t.amount)}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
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
