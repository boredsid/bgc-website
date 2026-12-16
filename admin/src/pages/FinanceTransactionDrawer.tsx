import { useEffect, useMemo, useState } from 'react';
import { useNavigate, useParams, useSearchParams } from 'react-router-dom';
import { FormDrawer } from '@/components/FormDrawer';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { Textarea } from '@/components/ui/textarea';
import { Button } from '@/components/ui/button';
import { fetchAdmin, showApiError } from '@/lib/api';
import { isValidDecimalRupee } from '@/lib/currency';
import { toast } from 'sonner';
import type {
  CorporateEvent,
  Event,
  FinanceAccount,
  FinanceCategory,
  FinancePaymentMethod,
  FinanceTransaction,
  FinanceTransactionType,
  Game,
} from '@/lib/types';

interface Draft {
  transaction_type: FinanceTransactionType;
  occurred_on: string;
  amount: number;
  title: string;
  category_id: string | null;
  from_account_id: string | null;
  to_account_id: string | null;
  payment_method: FinancePaymentMethod | null;
  event_id: string | null;
  corporate_event_id: string | null;
  game_id: string | null;
  notes: string | null;
  receipt_url: string | null;
}

function blankDraft(type: FinanceTransactionType, eventId: string | null): Draft {
  return {
    transaction_type: type,
    occurred_on: new Date().toISOString().slice(0, 10),
    amount: 0,
    title: type === 'transfer' ? 'Internal transfer' : '',
    category_id: null,
    from_account_id: null,
    to_account_id: null,
    payment_method: type === 'transfer' ? null : 'upi',
    event_id: eventId,
    corporate_event_id: null,
    game_id: null,
    notes: null,
    receipt_url: null,
  };
}

export default function FinanceTransactionDrawer() {
  const { id } = useParams();
  const [searchParams] = useSearchParams();
  const navigate = useNavigate();
  const requestedType = searchParams.get('type');
  const requestedEventId = searchParams.get('event_id');
  const initialType: FinanceTransactionType = requestedType === 'income' || requestedType === 'transfer'
    ? requestedType
    : 'expense';

  const [draft, setDraft] = useState<Draft>(() => blankDraft(initialType, requestedEventId));
  const [amountInput, setAmountInput] = useState('');
  const [initial, setInitial] = useState<Draft | null>(null);
  const [source, setSource] = useState<FinanceTransaction['source']>('manual');
  const [sourceKey, setSourceKey] = useState<string | null>(null);
  const [accounts, setAccounts] = useState<FinanceAccount[]>([]);
  const [categories, setCategories] = useState<FinanceCategory[]>([]);
  const [events, setEvents] = useState<Event[]>([]);
  const [corporateEvents, setCorporateEvents] = useState<CorporateEvent[]>([]);
  const [games, setGames] = useState<Game[]>([]);
  const [saving, setSaving] = useState(false);
  const [serverError, setServerError] = useState<string | null>(null);
  const [showErrors, setShowErrors] = useState(false);

  useEffect(() => {
    Promise.all([
      fetchAdmin<{ accounts: FinanceAccount[]; categories: FinanceCategory[] }>('/api/admin/finance/bootstrap'),
      fetchAdmin<{ events: Event[] }>('/api/admin/events'),
      fetchAdmin<{ corporate_events: CorporateEvent[] }>('/api/admin/corporate-events').catch(() => ({ corporate_events: [] })),
      fetchAdmin<{ games: Game[] }>('/api/admin/games'),
    ])
      .then(([bootstrap, eventData, corporateData, gameData]) => {
        setAccounts(bootstrap.accounts);
        setCategories(bootstrap.categories);
        setEvents(eventData.events);
        setCorporateEvents(corporateData.corporate_events);
        setGames(gameData.games);

        if (!id) {
          const remembered = localStorage.getItem('admin.finance.lastAccountId');
          const account = bootstrap.accounts.find((item) => item.is_active && item.id === remembered)
            || bootstrap.accounts.find((item) => item.is_active && item.system_role === 'primary_bank')
            || bootstrap.accounts.find((item) => item.is_active && item.is_default);
          const category = bootstrap.categories.find((item) =>
            item.is_active && item.transaction_type === initialType,
          );
          setDraft((current) => {
            const next = {
              ...current,
              category_id: initialType === 'transfer' ? null : category?.id || null,
              from_account_id: initialType === 'expense' || initialType === 'transfer' ? account?.id || null : null,
              to_account_id: initialType === 'income' ? account?.id || null : null,
            };
            setInitial(next);
            return next;
          });
        }
      })
      .catch(showApiError);
  }, [id, initialType]);

  useEffect(() => {
    if (!id) return;
    fetchAdmin<{ transaction: FinanceTransaction }>(`/api/admin/finance/transactions/${id}`)
      .then(({ transaction }) => {
        const next: Draft = {
          transaction_type: transaction.transaction_type,
          occurred_on: transaction.occurred_on,
          amount: transaction.amount,
          title: transaction.title,
          category_id: transaction.category_id,
          from_account_id: transaction.from_account_id,
          to_account_id: transaction.to_account_id,
          payment_method: transaction.payment_method,
          event_id: transaction.event_id,
          corporate_event_id: transaction.corporate_event_id,
          game_id: transaction.game_id,
          notes: transaction.notes,
          receipt_url: transaction.receipt_url,
        };
        setDraft(next);
        setAmountInput(String(transaction.amount));
        setInitial(next);
        setSource(transaction.source);
        setSourceKey(transaction.source_key);
      })
      .catch(showApiError);
  }, [id]);

  const errors = useMemo(() => {
    const next: Record<string, string> = {};
    if (!draft.title.trim()) next.title = 'Add what this was for.';
    if (!draft.occurred_on) next.occurred_on = 'Choose a date.';
    if (!isValidDecimalRupee(draft.amount)) next.amount = 'Enter a positive amount (up to 2 decimal places).';
    if (draft.transaction_type === 'income' && !draft.to_account_id) next.to_account_id = 'Choose where the money was received.';
    if (draft.transaction_type === 'expense' && !draft.from_account_id) next.from_account_id = 'Choose which account paid.';
    if (draft.transaction_type !== 'transfer' && !draft.category_id) next.category_id = 'Choose a category.';
    if (draft.transaction_type === 'transfer') {
      if (!draft.from_account_id) next.from_account_id = 'Choose the sending account.';
      if (!draft.to_account_id) next.to_account_id = 'Choose the receiving account.';
      if (draft.from_account_id && draft.from_account_id === draft.to_account_id) {
        next.to_account_id = 'Choose a different receiving account.';
      }
    }
    return next;
  }, [draft]);

  const dirty = !!initial && JSON.stringify(initial) !== JSON.stringify(draft);
  const isSystemRazorpay =
    source === 'payment_link'
    || source === 'razorpay_fee'
    || source === 'razorpay_settlement'
    || source === 'razorpay_dispute'
    || (source === 'refund' && !!sourceKey?.startsWith('razorpay_refund:'));
  const editable = source !== 'registration' && source !== 'guild' && !isSystemRazorpay;
  const activeAccounts = accounts.filter(
    (account) => account.is_active || account.id === draft.from_account_id || account.id === draft.to_account_id,
  );
  const visibleCategories = categories.filter(
    (category) =>
      category.transaction_type === draft.transaction_type
      && (category.is_active || category.id === draft.category_id),
  );

  function close() {
    if (requestedEventId) {
      navigate(`/events/${requestedEventId}?tab=money`);
      return;
    }
    navigate('/money/ledger');
  }

  function update<K extends keyof Draft>(key: K, value: Draft[K]) {
    setDraft((current) => ({ ...current, [key]: value }));
  }

  function changeType(type: FinanceTransactionType) {
    if (!editable || !!id) return;
    const remembered = localStorage.getItem('admin.finance.lastAccountId');
    const account = accounts.find((item) => item.is_active && item.id === remembered)
      || accounts.find((item) => item.is_active && item.system_role === 'primary_bank')
      || accounts.find((item) => item.is_active && item.is_default);
    const category = categories.find((item) => item.is_active && item.transaction_type === type);
    setDraft((current) => ({
      ...current,
      transaction_type: type,
      title: current.title === 'Internal transfer' && type !== 'transfer' ? '' : current.title || (type === 'transfer' ? 'Internal transfer' : ''),
      category_id: type === 'transfer' ? null : category?.id || null,
      from_account_id: type === 'expense' || type === 'transfer' ? current.from_account_id || account?.id || null : null,
      to_account_id: type === 'income' ? current.to_account_id || account?.id || null : type === 'transfer' ? current.to_account_id : null,
      payment_method: type === 'transfer' ? null : current.payment_method || 'upi',
    }));
  }

  async function save() {
    setShowErrors(true);
    if (Object.keys(errors).length > 0 || !editable) return;
    setSaving(true);
    setServerError(null);
    try {
      const endpoint = id ? `/api/admin/finance/transactions/${id}` : '/api/admin/finance/transactions';
      await fetchAdmin(endpoint, {
        method: id ? 'PATCH' : 'POST',
        body: JSON.stringify(draft),
      });
      const accId = draft.transaction_type === 'income' ? draft.to_account_id : draft.from_account_id;
      if (accId) localStorage.setItem('admin.finance.lastAccountId', accId);
      toast.success(id ? 'Entry updated' : 'Recorded in ledger');
      close();
    } catch (error) {
      setServerError(error instanceof Error ? error.message : 'Something went wrong.');
    } finally {
      setSaving(false);
    }
  }

  async function voidTransaction() {
    if (!id) return;
    const reason = window.prompt('Why are you voiding this entry?')?.trim();
    if (!reason) return;
    try {
      await fetchAdmin(`/api/admin/finance/transactions/${id}/void`, {
        method: 'POST',
        body: JSON.stringify({ reason }),
      });
      toast.success('Entry voided');
      close();
    } catch (error) {
      showApiError(error);
    }
  }

  function field(key: keyof Draft, label: string, control: React.ReactNode, hint?: string) {
    const error = showErrors ? errors[key] : undefined;
    return (
      <div className="min-w-0 space-y-1.5">
        <Label className={error ? 'text-[#991B1B]' : 'text-[#1A1A1A] font-medium'}>{label}</Label>
        {control}
        {hint && !error && <div className="text-xs text-[#5E574C]">{hint}</div>}
        {error && <div className="text-xs text-[#991B1B]">{error}</div>}
      </div>
    );
  }

  const saveLabel = id
    ? 'Save changes'
    : draft.transaction_type === 'expense'
      ? 'Save expense'
      : draft.transaction_type === 'income'
        ? 'Save income'
        : 'Save move';

  return (
    <FormDrawer
      open
      title={id ? 'Ledger entry' : 'Record money'}
      dirty={dirty}
      saving={saving}
      saveLabel={saveLabel}
      onCancel={close}
      onSave={save}
      errorCount={showErrors ? Object.keys(errors).length : 0}
      errorMessage={serverError}
    >
      {id && !initial ? <p className="text-sm text-[#5E574C]">Loading…</p> : (
        <div className="space-y-4">
          {!editable && (
            <div className="fr-card-needs p-3.5 text-sm text-[#1A1A1A]">
              {isSystemRazorpay
                ? 'Recorded automatically from Razorpay and locked so the ledger matches settlements to the exact paise.'
                : `Kept in sync with its ${source === 'registration' ? 'booking' : 'Guild membership'}. Edit that record to change the amount.`}
            </div>
          )}

          {/* Segmented Money out / Money in / Move */}
          <div
            role="radiogroup"
            aria-label="Type"
            className="grid grid-cols-3 rounded-xl bg-[#EDE3D3] p-1 gap-1"
          >
            {([
              { id: 'expense', label: 'Money out' },
              { id: 'income', label: 'Money in' },
              { id: 'transfer', label: 'Move' },
            ] as const).map((opt) => {
              const active = draft.transaction_type === opt.id;
              return (
                <button
                  key={opt.id}
                  type="button"
                  role="radio"
                  aria-checked={active}
                  disabled={!editable || !!id}
                  onClick={() => changeType(opt.id)}
                  className={`py-2 rounded-lg text-sm transition-colors ${
                    active
                      ? 'bg-white text-[#1A1A1A] font-bold shadow-xs'
                      : 'text-[#5E574C] font-medium hover:text-[#1A1A1A]'
                  }`}
                >
                  {opt.label}
                </button>
              );
            })}
          </div>

          {/* Big ₹ amount input */}
          {field('amount', 'Amount', (
            <label className="flex items-center gap-2 rounded-xl border border-[#CDBFA9] bg-white px-3.5 h-14 focus-within:border-[#1A1A1A]">
              <span className="sg text-[28px] font-bold text-[#1A1A1A]">₹</span>
              <input
                type="text"
                inputMode="decimal"
                aria-label="Amount"
                disabled={!editable}
                value={amountInput}
                onChange={(e) => {
                  const raw = e.target.value.replace(/[^0-9.]/g, '');
                  setAmountInput(raw);
                  const n = Number(raw);
                  update('amount', Number.isFinite(n) ? n : 0);
                }}
                placeholder="0"
                className="sg text-[28px] font-bold text-[#1A1A1A] w-full bg-transparent outline-none tabular-nums"
              />
            </label>
          ))}

          {field('title', 'What for', (
            <Input
              value={draft.title}
              onChange={(event) => update('title', event.target.value)}
              placeholder="e.g. Venue payout, Mind Games"
              disabled={!editable}
              className="h-11"
            />
          ))}

          <div className="grid gap-3 grid-cols-2">
            {draft.transaction_type !== 'transfer' && field('category_id', 'Category', (
              <Select value={draft.category_id || ''} onValueChange={(value) => update('category_id', value)} disabled={!editable}>
                <SelectTrigger className="h-11 bg-white border-[#CDBFA9]"><SelectValue placeholder="Choose category" /></SelectTrigger>
                <SelectContent>{visibleCategories.map((category) => <SelectItem key={category.id} value={category.id}>{category.name}</SelectItem>)}</SelectContent>
              </Select>
            ))}

            {(draft.transaction_type === 'expense' || draft.transaction_type === 'transfer') && field('from_account_id', 'Paid from', (
              <Select value={draft.from_account_id || ''} onValueChange={(value) => update('from_account_id', value)} disabled={!editable}>
                <SelectTrigger className="h-11 bg-white border-[#CDBFA9]"><SelectValue placeholder="Choose account" /></SelectTrigger>
                <SelectContent>{activeAccounts.map((account) => <SelectItem key={account.id} value={account.id}>{account.name}</SelectItem>)}</SelectContent>
              </Select>
            ))}

            {(draft.transaction_type === 'income' || draft.transaction_type === 'transfer') && field('to_account_id', 'Received in', (
              <Select value={draft.to_account_id || ''} onValueChange={(value) => update('to_account_id', value)} disabled={!editable}>
                <SelectTrigger className="h-11 bg-white border-[#CDBFA9]"><SelectValue placeholder="Choose account" /></SelectTrigger>
                <SelectContent>{activeAccounts.map((account) => <SelectItem key={account.id} value={account.id}>{account.name}</SelectItem>)}</SelectContent>
              </Select>
            ))}
          </div>

          <div className="grid gap-3 grid-cols-2">
            {field('occurred_on', 'Date', (
              <Input
                type="date"
                value={draft.occurred_on}
                onChange={(event) => update('occurred_on', event.target.value)}
                disabled={!editable}
                className="h-11 bg-white border-[#CDBFA9] text-sm"
              />
            ))}
            {draft.transaction_type !== 'transfer' && (
              <div className="min-w-0 space-y-1.5">
                <Label className="text-[#1A1A1A] font-medium">How</Label>
                <Select
                  value={draft.payment_method || 'other'}
                  onValueChange={(value) => update('payment_method', value as FinancePaymentMethod)}
                  disabled={!editable}
                >
                  <SelectTrigger className="h-11 w-full bg-white border-[#CDBFA9]"><SelectValue /></SelectTrigger>
                  <SelectContent>
                    <SelectItem value="upi">UPI</SelectItem>
                    <SelectItem value="cash">Cash</SelectItem>
                    <SelectItem value="bank_transfer">Bank transfer</SelectItem>
                    <SelectItem value="card">Card</SelectItem>
                    <SelectItem value="other">Other</SelectItem>
                  </SelectContent>
                </Select>
              </div>
            )}
          </div>

          {draft.transaction_type !== 'transfer' && (
            <div className="space-y-3">
              {field('event_id', 'Event (optional)', (
                <Select value={draft.event_id || '__none'} onValueChange={(value) => update('event_id', value === '__none' ? null : value)} disabled={!editable}>
                  <SelectTrigger className="h-11 bg-white border-[#CDBFA9]"><SelectValue /></SelectTrigger>
                  <SelectContent>
                    <SelectItem value="__none">No event</SelectItem>
                    {events.map((event) => <SelectItem key={event.id} value={event.id}>{event.name}</SelectItem>)}
                  </SelectContent>
                </Select>
              ), "Shows up in that event's profit")}

              <div className="grid gap-3 grid-cols-2 items-end">
                <div className="min-w-0 space-y-1.5">
                  <Label className="text-[#5E574C] text-xs">Corporate showcase (optional)</Label>
                  <Select value={draft.corporate_event_id || '__none'} onValueChange={(value) => update('corporate_event_id', value === '__none' ? null : value)} disabled={!editable}>
                    <SelectTrigger className="h-10 w-full bg-white border-[#CDBFA9]"><SelectValue /></SelectTrigger>
                    <SelectContent>
                      <SelectItem value="__none">None</SelectItem>
                      {corporateEvents.map((event) => <SelectItem key={event.id} value={event.id}>{event.title || event.company_name}</SelectItem>)}
                    </SelectContent>
                  </Select>
                </div>
                <div className="min-w-0 space-y-1.5">
                  <Label className="text-[#5E574C] text-xs">Game (optional)</Label>
                  <Select value={draft.game_id || '__none'} onValueChange={(value) => update('game_id', value === '__none' ? null : value)} disabled={!editable}>
                    <SelectTrigger className="h-10 w-full bg-white border-[#CDBFA9]"><SelectValue /></SelectTrigger>
                    <SelectContent>
                      <SelectItem value="__none">None</SelectItem>
                      {games.map((game) => <SelectItem key={game.id} value={game.id}>{game.title}</SelectItem>)}
                    </SelectContent>
                  </Select>
                </div>
              </div>
            </div>
          )}

          <div className="space-y-1.5">
            <Label className="text-[#1A1A1A] font-medium">Receipt link (optional)</Label>
            <Input
              type="url"
              value={draft.receipt_url || ''}
              onChange={(event) => update('receipt_url', event.target.value || null)}
              placeholder="Google Drive or invoice link"
              disabled={!editable}
            />
          </div>

          <div className="space-y-1.5">
            <Label className="text-[#1A1A1A] font-medium">Notes (optional)</Label>
            <Textarea
              value={draft.notes || ''}
              onChange={(event) => update('notes', event.target.value || null)}
              placeholder="Anything to remember"
              rows={2}
              disabled={!editable}
            />
          </div>

          {id && editable && (
            <div className="border-t border-[#E5DACB] pt-4 space-y-1.5">
              <Button type="button" variant="destructive" size="sm" onClick={voidTransaction}>
                Void entry
              </Button>
              <p className="text-xs text-[#5E574C]">
                Voiding keeps the audit trail but removes the amount from totals.
              </p>
            </div>
          )}
        </div>
      )}
    </FormDrawer>
  );
}
