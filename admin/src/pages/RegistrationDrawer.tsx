import { useCallback, useEffect, useMemo, useState } from 'react';
import { useNavigate, useParams } from 'react-router-dom';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { Checkbox } from '@/components/ui/checkbox';
import { FormDrawer } from '@/components/FormDrawer';
import { PaymentDetailsFields } from '@/components/PaymentDetailsFields';
import { NumberInput } from '@/components/NumberInput';
import { EmailStatusIcon, resolveEmailStatus } from '@/components/EmailStatusIcon';
import { RazorpayDetailsCard } from '@/components/RazorpayDetailsCard';
import { CancelBookingDialog } from '@/components/CancelBookingDialog';
import { fetchAdmin, showApiError } from '@/lib/api';
import { validateRegistration, type ValidationErrors } from '@/lib/validation';
import { useWhoAmI } from '@/lib/whoami';
import { toast } from 'sonner';
import type {
  Registration,
  Event,
  CustomQuestion,
  FinanceAccount,
  FinanceCategory,
  PaymentOrderSummary,
  RazorpayPaymentSummary,
  RazorpayRefundSummary,
} from '@/lib/types';

interface RegistrationDetailResponse {
  registration: Registration;
  payment_orders?: PaymentOrderSummary[];
  razorpay_payments?: RazorpayPaymentSummary[];
  razorpay_refunds?: RazorpayRefundSummary[];
}

export default function RegistrationDrawer({
  embedded = false,
  onCloseEmbedded,
}: {
  embedded?: boolean;
  onCloseEmbedded?: () => void;
} = {}) {
  const navigate = useNavigate();
  const { id } = useParams();
  const who = useWhoAmI();
  const isGuest = who?.role === 'guest';

  const [reg, setReg] = useState<Registration | null>(null);
  const [initial, setInitial] = useState<Registration | null>(null);
  const [event, setEvent] = useState<Event | null>(null);
  const [paymentOrders, setPaymentOrders] = useState<PaymentOrderSummary[]>([]);
  const [razorpayPayments, setRazorpayPayments] = useState<RazorpayPaymentSummary[]>([]);
  const [razorpayRefunds, setRazorpayRefunds] = useState<RazorpayRefundSummary[]>([]);
  const [cancelDialogOpen, setCancelDialogOpen] = useState(false);
  const [userBalance, setUserBalance] = useState<number | null>(null);
  const [saving, setSaving] = useState(false);
  const [showErrors, setShowErrors] = useState(false);
  const [serverError, setServerError] = useState<string | null>(null);
  const [financeAccounts, setFinanceAccounts] = useState<FinanceAccount[]>([]);

  const loadDetail = useCallback(() => {
    if (!id) return;
    fetchAdmin<RegistrationDetailResponse>(`/api/admin/registrations/${id}`)
      .then((r) => {
        setReg(r.registration);
        setInitial(r.registration);
        setPaymentOrders(r.payment_orders || []);
        setRazorpayPayments(r.razorpay_payments || []);
        setRazorpayRefunds(r.razorpay_refunds || []);
        if (!isGuest && r.registration.user_id) {
          fetchAdmin<{ credit_balance: number }>(`/api/admin/users/${r.registration.user_id}`)
            .then((u) => setUserBalance(u.credit_balance))
            .catch(() => setUserBalance(null));
        }
        if (isGuest) {
          const guestEvent = (who?.events ?? []).find((e) => e.id === r.registration.event_id);
          if (guestEvent) setEvent(guestEvent as unknown as Event);
          return null;
        }
        return fetchAdmin<{ event: Event }>(`/api/admin/events/${r.registration.event_id}`);
      })
      .then((r) => { if (r) setEvent(r.event); })
      .catch(showApiError);
  }, [id, isGuest, who]);

  useEffect(() => {
    loadDetail();
  }, [loadDetail]);

  useEffect(() => {
    if (isGuest) return;
    fetchAdmin<{ accounts: FinanceAccount[]; categories: FinanceCategory[] }>('/api/admin/finance/bootstrap')
      .then((data) => setFinanceAccounts(data.accounts))
      .catch(showApiError);
  }, [isGuest]);

  const emailInfo = useMemo(
    () => (reg ? resolveEmailStatus({
      email_status: reg.email_status,
      email: initial?.email ?? reg.email,
      email_sent_at: reg.email_sent_at,
      email_error: reg.email_error,
      created_at: reg.created_at,
    }) : null),
    [reg, initial?.email],
  );

  useEffect(() => {
    if (!id || emailInfo?.state !== 'sending') return;
    const timer = window.setInterval(() => {
      fetchAdmin<{ registration: Registration }>(`/api/admin/registrations/${id}`)
        .then((r) => {
          const patch = {
            email_status: r.registration.email_status ?? null,
            email_sent_at: r.registration.email_sent_at ?? null,
            email_error: r.registration.email_error ?? null,
          };
          setReg((curr) => (curr ? { ...curr, ...patch } : curr));
          setInitial((curr) => (curr ? { ...curr, ...patch } : curr));
        })
        .catch(() => {});
    }, 3000);
    return () => window.clearInterval(timer);
  }, [id, emailInfo?.state]);

  const errors: ValidationErrors = useMemo(() => {
    if (!reg) return {};
    return validateRegistration({
      name: reg.name,
      phone: reg.phone,
      email: reg.email,
      seats: reg.seats,
      total_amount: reg.total_amount,
      payment_status: reg.payment_status,
    });
  }, [reg]);
  const errorCount = Object.keys(errors).length;
  const dirty = useMemo(() => JSON.stringify(reg) !== JSON.stringify(initial), [reg, initial]);

  function close() {
    if (embedded && onCloseEmbedded) onCloseEmbedded();
    else navigate(-1);
  }

  async function save() {
    if (!reg) return;
    setShowErrors(true);
    if (errorCount > 0) {
      const first = Object.keys(errors)[0];
      const el = document.getElementById(`field-${first}`);
      el?.scrollIntoView({ block: 'center', behavior: 'smooth' });
      el?.focus();
      return;
    }
    setSaving(true);
    setServerError(null);
    try {
      await fetchAdmin(`/api/admin/registrations/${reg.id}`, {
        method: 'PATCH',
        body: JSON.stringify(reg),
      });
      toast.success('Booking updated');
      close();
    } catch (err) {
      setServerError(err instanceof Error ? err.message : 'Something went wrong.');
    } finally {
      setSaving(false);
    }
  }

  function set<K extends keyof Registration>(k: K, v: Registration[K]) {
    setReg((r) => (r ? { ...r, [k]: v } : r));
  }

  function setAnswer(qid: string, value: string | boolean) {
    setReg((r) => {
      if (!r) return r;
      const next = { ...(r.custom_answers || {}) };
      if (value === '' || value === false) delete next[qid];
      else next[qid] = value;
      return { ...r, custom_answers: next };
    });
  }

  function field(key: string, label: string, control: React.ReactNode) {
    const err = showErrors ? errors[key] : undefined;
    return (
      <div id={`field-${key}`}>
        <Label className={err ? 'text-destructive' : undefined}>{label}</Label>
        {control}
        {err && <div className="text-xs text-destructive mt-1">{err}</div>}
      </div>
    );
  }

  const customQuestions: CustomQuestion[] = (event?.custom_questions || []) as CustomQuestion[];
  const answers = reg?.custom_answers || {};
  const isLockedRazorpay =
    initial?.payment_provider === 'razorpay'
    && initial?.payment_status === 'confirmed'
    && !!initial?.razorpay_payment_id;
  const capturedPayment = razorpayPayments.find((p) => p.status === 'captured' || p.status === 'refunded') ?? null;

  return (
    <FormDrawer
      open
      title="Edit registration"
      dirty={dirty}
      saving={saving}
      onCancel={close}
      onSave={save}
      errorCount={showErrors ? errorCount : 0}
      errorMessage={serverError}
    >
      {!reg ? <p>Loading…</p> : (
        <div className="space-y-3">
          {field('name', 'Name', (
            <Input value={reg.name} onChange={(e) => set('name', e.target.value)} />
          ))}
          {field('phone', 'Phone', (
            <Input value={reg.phone} onChange={(e) => set('phone', e.target.value)} />
          ))}
          {field('email', 'Email', (
            <Input value={reg.email || ''} onChange={(e) => set('email', e.target.value)} />
          ))}
          {emailInfo && (
            <div className="flex items-start gap-2 rounded-md border bg-muted/30 px-3 py-2 text-xs">
              <EmailStatusIcon
                status={reg.email_status}
                email={initial?.email ?? reg.email}
                sentAt={reg.email_sent_at}
                error={reg.email_error}
                createdAt={reg.created_at}
              />
              <div className="min-w-0 pt-0.5">
                <div className="font-medium text-foreground">{emailInfo.label}</div>
                {emailInfo.detail && (
                  <div className={emailInfo.state === 'failed' ? 'text-destructive break-words' : 'text-muted-foreground'}>
                    {emailInfo.detail}
                  </div>
                )}
              </div>
            </div>
          )}

          <RazorpayDetailsCard
            entityType="registration"
            entityId={reg.id}
            customerName={reg.name}
            customerEmail={reg.email}
            itemLabel={event?.name || 'BGC Event'}
            status={initial?.payment_status ?? reg.payment_status}
            baseAmountInr={reg.total_amount}
            paymentProvider={reg.payment_provider}
            paymentExpiresAt={reg.payment_expires_at}
            orders={paymentOrders}
            payments={razorpayPayments}
            refunds={razorpayRefunds}
            isGuest={isGuest}
            onChanged={loadDetail}
          />

          {field('seats', 'Seats', (
            <NumberInput
              value={reg.seats}
              onChange={(n) => set('seats', n ?? 1)}
              aria-label="Seats"
            />
          ))}
          {field('total_amount', 'Total amount (₹)', (
            <NumberInput
              value={reg.total_amount}
              onChange={(n) => set('total_amount', n ?? 0)}
              allowRupees
              disabled={isLockedRazorpay}
              aria-label="Total amount"
            />
          ))}
          {isLockedRazorpay && (
            <p className="text-xs text-muted-foreground">
              Amount and payment details are locked to the verified Razorpay transaction. Use <strong>Cancel registration</strong> or <strong>Issue Razorpay refund</strong> to return funds.
            </p>
          )}
          {field('payment_status', 'Payment status', (
            <Select
              value={reg.payment_status}
              onValueChange={(v) => {
                const next = v as Registration['payment_status'];
                if (next === 'cancelled' && initial?.payment_status !== 'cancelled') {
                  setCancelDialogOpen(true);
                  return;
                }
                setReg((current) => {
                  if (!current) return current;
                  if (next !== 'confirmed' || current.payment_status === 'confirmed' || current.total_amount <= 0) {
                    return { ...current, payment_status: next };
                  }
                  const remembered = localStorage.getItem('admin.finance.lastAccountId');
                  const account = financeAccounts.find((item) => item.is_active && item.id === remembered)
                    || financeAccounts.find((item) => item.is_active && item.is_default);
                  return {
                    ...current,
                    payment_status: next,
                    payment_account_id: current.payment_account_id || account?.id || null,
                    paid_at: current.paid_at || new Date().toISOString().slice(0, 10),
                    payment_method: current.payment_method || 'upi',
                  };
                });
              }}
            >
              <SelectTrigger><SelectValue /></SelectTrigger>
              <SelectContent>
                {!isLockedRazorpay && <SelectItem value="pending">Pending</SelectItem>}
                <SelectItem value="confirmed">Confirmed</SelectItem>
                <SelectItem value="cancelled">Cancelled</SelectItem>
              </SelectContent>
            </Select>
          ))}
          {!isGuest && !isLockedRazorpay && reg.payment_status === 'confirmed' && reg.total_amount > 0 && (
            <div className="rounded-md border bg-muted/30 p-3">
              <div className="text-sm font-medium mb-2">Payment details</div>
              <PaymentDetailsFields
                accounts={financeAccounts}
                value={{
                  payment_account_id: reg.payment_account_id || '',
                  paid_at: reg.paid_at?.slice(0, 10) || '',
                  payment_method: reg.payment_method || 'upi',
                }}
                onChange={(value) => {
                  setReg((current) => current ? {
                    ...current,
                    ...value,
                  } : current);
                  if (value.payment_account_id) {
                    localStorage.setItem('admin.finance.lastAccountId', value.payment_account_id);
                  }
                }}
              />
            </div>
          )}
          {(() => {
            const refund = (reg.total_amount || 0) + (reg.credits_applied || 0);
            const initialStatus = initial?.payment_status;
            if (reg.payment_status === 'confirmed' && initialStatus === 'cancelled' && refund > 0) {
              if (userBalance !== null && userBalance < refund) {
                return <p className="text-xs text-destructive">Cannot reverse — needs ₹{refund} credit, user has ₹{userBalance}.</p>;
              }
              return <p className="text-xs text-muted-foreground">Reversing will deduct ₹{refund} from credits (user has ₹{userBalance ?? '?'}).</p>;
            }
            return null;
          })()}
          {field('source', 'Source', (
            <Input value={reg.source || ''} onChange={(e) => set('source', e.target.value || null)} />
          ))}

          {customQuestions.length > 0 && (
            <div className="space-y-2 pt-2 border-t">
              <div className="text-sm font-medium">Custom answers</div>
              {customQuestions.map((q) => (
                <div key={q.id}>
                  <Label>{q.label}{q.required && ' *'}</Label>
                  {q.type === 'text' && (
                    <Input
                      value={(answers[q.id] as string) || ''}
                      onChange={(e) => setAnswer(q.id, e.target.value)}
                    />
                  )}
                  {q.type === 'checkbox' && (
                    <div className="flex items-center gap-2 mt-1">
                      <Checkbox
                        checked={!!answers[q.id]}
                        onCheckedChange={(c) => setAnswer(q.id, !!c)}
                      />
                      <span className="text-sm">Yes</span>
                    </div>
                  )}
                  {(q.type === 'select' || q.type === 'radio') && (
                    <Select
                      value={(answers[q.id] as string) || ''}
                      onValueChange={(v) => setAnswer(q.id, v)}
                    >
                      <SelectTrigger><SelectValue placeholder="Pick one" /></SelectTrigger>
                      <SelectContent>
                        {(q.options || []).map((o) => (
                          <SelectItem key={o.value} value={o.value}>{o.value}</SelectItem>
                        ))}
                      </SelectContent>
                    </Select>
                  )}
                </div>
              ))}
            </div>
          )}

          {initial && initial.payment_status !== 'cancelled' && (
            <div className="border-t pt-3 flex items-center justify-between gap-2">
              <div className="text-xs text-muted-foreground">
                Need to cancel? Choose BGC Store Credit (default){!isGuest && reg.razorpay_payment_id ? ' or Razorpay refund' : ''}.
              </div>
              <Button type="button" variant="destructive" size="sm" onClick={() => setCancelDialogOpen(true)}>
                Cancel registration…
              </Button>
            </div>
          )}

          <div className="text-xs text-muted-foreground pt-2">Discount is locked once a registration is created — change via the database if needed.</div>

          <CancelBookingDialog
            open={cancelDialogOpen}
            entityType="registration"
            entityId={reg.id}
            customerName={reg.name}
            itemLabel={event?.name || 'BGC Event'}
            isPaid={initial?.payment_status === 'confirmed'}
            baseAmountInr={reg.total_amount}
            creditsAppliedInr={reg.credits_applied || 0}
            convenienceFeePaise={reg.convenience_fee_paise}
            razorpayPaymentId={reg.razorpay_payment_id}
            capturedAmountPaise={capturedPayment?.amount_paise}
            alreadyRefundedPaise={capturedPayment?.amount_refunded_paise ?? reg.refunded_amount_paise ?? 0}
            allowRazorpayRefund={!isGuest}
            onClose={() => setCancelDialogOpen(false)}
            onCancelled={loadDetail}
          />
        </div>
      )}
    </FormDrawer>
  );
}
