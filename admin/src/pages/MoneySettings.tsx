import { useCallback, useEffect, useState } from 'react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { PageHeader, StatusChip } from '@/components/fr';
import { FinanceReconcileDialog } from '@/components/FinanceReconcileDialog';
import { fetchAdmin, showApiError } from '@/lib/api';
import { useRevalidate } from '@/lib/revalidate';
import { toast } from 'sonner';
import type { FinanceAccount, FinanceCategory, FinanceSummary, FinanceTransactionType } from '@/lib/types';

const ACCOUNT_TYPE_LABELS: Record<FinanceAccount['account_type'], string> = {
  person: 'Person',
  organisation: 'Organisation',
  other: 'Other',
};

export default function MoneySettings() {
  const [accounts, setAccounts] = useState<FinanceAccount[]>([]);
  const [categories, setCategories] = useState<FinanceCategory[]>([]);
  const [untracked, setUntracked] = useState<FinanceSummary['untracked']>({ registrations: [], guild_members: [] });
  const [loading, setLoading] = useState(true);

  const [accountName, setAccountName] = useState('');
  const [accountType, setAccountType] = useState<FinanceAccount['account_type']>('person');
  const [categoryName, setCategoryName] = useState('');
  const [categoryType, setCategoryType] = useState<Exclude<FinanceTransactionType, 'transfer'>>('expense');
  const [saving, setSaving] = useState(false);
  const [reconcileOpen, setReconcileOpen] = useState(false);

  const refresh = useCallback(() => {
    setLoading(true);
    const today = new Date().toLocaleDateString('en-CA');
    const first = `${today.slice(0, 7)}-01`;
    Promise.all([
      fetchAdmin<{ accounts: FinanceAccount[]; categories: FinanceCategory[] }>('/api/admin/finance/bootstrap'),
      fetchAdmin<FinanceSummary>(`/api/admin/finance/summary?date_from=${first}&date_to=${today}`).catch(() => null),
    ])
      .then(([boot, sum]) => {
        setAccounts(boot.accounts);
        setCategories(boot.categories);
        if (sum) setUntracked(sum.untracked);
      })
      .catch(showApiError)
      .finally(() => setLoading(false));
  }, []);

  useEffect(() => { refresh(); }, [refresh]);
  useRevalidate(refresh);

  async function addAccount() {
    if (!accountName.trim()) return;
    setSaving(true);
    try {
      await fetchAdmin('/api/admin/finance/accounts', {
        method: 'POST',
        body: JSON.stringify({ name: accountName.trim(), account_type: accountType }),
      });
      setAccountName('');
      toast.success('Account added');
      refresh();
    } catch (error) {
      showApiError(error);
    } finally {
      setSaving(false);
    }
  }

  async function updateAccount(account: FinanceAccount, updates: Partial<FinanceAccount>) {
    try {
      await fetchAdmin(`/api/admin/finance/accounts/${account.id}`, {
        method: 'PATCH',
        body: JSON.stringify(updates),
      });
      toast.success('Account updated');
      refresh();
    } catch (error) {
      showApiError(error);
    }
  }

  async function addCategory() {
    if (!categoryName.trim()) return;
    setSaving(true);
    try {
      await fetchAdmin('/api/admin/finance/categories', {
        method: 'POST',
        body: JSON.stringify({ name: categoryName.trim(), transaction_type: categoryType }),
      });
      setCategoryName('');
      toast.success('Category added');
      refresh();
    } catch (error) {
      showApiError(error);
    } finally {
      setSaving(false);
    }
  }

  async function toggleCategory(category: FinanceCategory) {
    try {
      await fetchAdmin(`/api/admin/finance/categories/${category.id}`, {
        method: 'PATCH',
        body: JSON.stringify({ is_active: !category.is_active }),
      });
      refresh();
    } catch (error) {
      showApiError(error);
    }
  }

  const untrackedTotal = untracked.registrations.length + untracked.guild_members.length;

  return (
    <div className="space-y-6 max-w-4xl pb-6">
      <PageHeader
        section="Money"
        backTo="/money"
        backLabel="Money"
        title="Settings"
        subtitle="Accounts, settlement bank, and ledger categories."
      />

      {untrackedTotal > 0 && (
        <div className="fr-card-needs p-4 flex flex-wrap items-center justify-between gap-3">
          <div className="text-sm text-[#1A1A1A]">
            <strong>{untrackedTotal} paid {untrackedTotal === 1 ? 'record has' : 'records have'} no ledger entry yet.</strong>{' '}
            Assign them to an account so account balances match.
          </div>
          <Button variant="decision" size="sm" onClick={() => setReconcileOpen(true)}>
            Reconcile {untrackedTotal}
          </Button>
        </div>
      )}

      {loading ? (
        <div className="fr-card p-6 text-sm text-[#5E574C]">Loading settings…</div>
      ) : (
        <div className="space-y-8">
          {/* Accounts */}
          <section className="space-y-3">
            <div>
              <h2 className="sg text-[20px] font-bold text-[#1A1A1A]">Accounts</h2>
              <p className="text-sm text-[#5E574C]">Where BGC money sits, gets paid in, or settles from Razorpay.</p>
            </div>

            <div className="fr-card overflow-hidden">
              {accounts.map((account) => (
                <div key={account.id} className="fr-row flex-wrap justify-between gap-3">
                  <div className="min-w-0 flex-1">
                    <div className="flex items-center gap-2 flex-wrap">
                      <span className={`font-semibold text-[16px] ${account.is_active ? 'text-[#1A1A1A]' : 'text-[#5E574C] line-through'}`}>
                        {account.name}
                      </span>
                      {account.system_role === 'razorpay_clearing' && (
                        <StatusChip tone="teal" className="text-[11px]">Razorpay clearing</StatusChip>
                      )}
                      {account.system_role === 'primary_bank' && (
                        <StatusChip tone="confirmed" className="text-[11px]">Settlement bank</StatusChip>
                      )}
                      {account.is_default && (
                        <StatusChip tone="neutral" className="text-[11px]">Default</StatusChip>
                      )}
                    </div>
                    <div className="text-xs text-[#5E574C] mt-0.5">
                      {ACCOUNT_TYPE_LABELS[account.account_type] ?? account.account_type}
                      {account.system_role === 'razorpay_clearing' ? ' · holds online payments until Razorpay pays out' : ''}
                      {account.system_role === 'primary_bank' ? ' · receives Razorpay bank payouts automatically' : ''}
                    </div>
                  </div>
                  <div className="flex flex-wrap gap-1.5">
                    {account.is_active && account.system_role !== 'razorpay_clearing' && account.system_role !== 'primary_bank' && account.account_type === 'organisation' && (
                      <Button variant="outline" size="sm" onClick={() => updateAccount(account, { system_role: 'primary_bank' })}>
                        Set as settlement bank
                      </Button>
                    )}
                    {account.is_active && !account.is_default && account.system_role !== 'razorpay_clearing' && (
                      <Button variant="outline" size="sm" onClick={() => updateAccount(account, { is_default: true })}>
                        Make default
                      </Button>
                    )}
                    {account.system_role !== 'razorpay_clearing' && (
                      <Button
                        variant="ghost"
                        size="sm"
                        onClick={() => updateAccount(account, { is_active: !account.is_active })}
                      >
                        {account.is_active ? 'Archive' : 'Restore'}
                      </Button>
                    )}
                  </div>
                </div>
              ))}
            </div>

            <div className="fr-card p-4 flex flex-col sm:flex-row gap-3 items-end">
              <div className="flex-1 w-full space-y-1.5">
                <Label htmlFor="new-acc-name">Add an account</Label>
                <Input
                  id="new-acc-name"
                  value={accountName}
                  onChange={(e) => setAccountName(e.target.value)}
                  placeholder="e.g. BGC Current Account, Cash box"
                />
              </div>
              <div className="w-full sm:w-44 space-y-1.5">
                <Label>Kind</Label>
                <Select value={accountType} onValueChange={(v) => setAccountType(v as FinanceAccount['account_type'])}>
                  <SelectTrigger className="bg-white border-[#CDBFA9]"><SelectValue /></SelectTrigger>
                  <SelectContent>
                    <SelectItem value="organisation">Organisation</SelectItem>
                    <SelectItem value="person">Person</SelectItem>
                    <SelectItem value="other">Other</SelectItem>
                  </SelectContent>
                </Select>
              </div>
              <Button onClick={addAccount} disabled={saving || !accountName.trim()}>
                Add account
              </Button>
            </div>
          </section>

          {/* Categories */}
          <section className="space-y-3">
            <div>
              <h2 className="sg text-[20px] font-bold text-[#1A1A1A]">Categories</h2>
              <p className="text-sm text-[#5E574C]">Used to group money in and money out on Overview and Ledger.</p>
            </div>

            <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
              {(['expense', 'income'] as const).map((kind) => (
                <div key={kind} className="fr-card overflow-hidden">
                  <div className="px-4 py-2.5 bg-[#FBF7F1] border-b border-[#EDE4D8] fr-lbl">
                    {kind === 'expense' ? 'Money out' : 'Money in'}
                  </div>
                  {categories
                    .filter((c) => c.transaction_type === kind)
                    .map((c) => (
                      <div key={c.id} className="fr-row justify-between text-sm">
                        <span className={c.is_active ? 'font-medium text-[#1A1A1A]' : 'text-[#5E574C] line-through'}>
                          {c.name}
                        </span>
                        <Button variant="ghost" size="sm" onClick={() => toggleCategory(c)}>
                          {c.is_active ? 'Hide' : 'Show'}
                        </Button>
                      </div>
                    ))}
                </div>
              ))}
            </div>

            <div className="fr-card p-4 flex flex-col sm:flex-row gap-3 items-end">
              <div className="flex-1 w-full space-y-1.5">
                <Label htmlFor="new-cat-name">Add a category</Label>
                <Input
                  id="new-cat-name"
                  value={categoryName}
                  onChange={(e) => setCategoryName(e.target.value)}
                  placeholder="e.g. Printing, Venue, Merch"
                />
              </div>
              <div className="w-full sm:w-44 space-y-1.5">
                <Label>Type</Label>
                <Select value={categoryType} onValueChange={(v) => setCategoryType(v as Exclude<FinanceTransactionType, 'transfer'>)}>
                  <SelectTrigger className="bg-white border-[#CDBFA9]"><SelectValue /></SelectTrigger>
                  <SelectContent>
                    <SelectItem value="expense">Money out</SelectItem>
                    <SelectItem value="income">Money in</SelectItem>
                  </SelectContent>
                </Select>
              </div>
              <Button onClick={addCategory} disabled={saving || !categoryName.trim()}>
                Add category
              </Button>
            </div>
          </section>
        </div>
      )}

      <FinanceReconcileDialog
        open={reconcileOpen}
        accounts={accounts}
        untracked={untracked}
        onClose={() => setReconcileOpen(false)}
        onReconciled={refresh}
      />
    </div>
  );
}
