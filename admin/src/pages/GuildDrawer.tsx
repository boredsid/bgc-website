import { useCallback, useEffect, useMemo, useState } from 'react';
import { useNavigate, useParams, Link } from 'react-router-dom';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { FormDrawer } from '@/components/FormDrawer';
import { NumberInput } from '@/components/NumberInput';
import { PaymentDetailsFields } from '@/components/PaymentDetailsFields';
import { EmailStatusIcon, resolveEmailStatus } from '@/components/EmailStatusIcon';
import { RazorpayDetailsCard } from '@/components/RazorpayDetailsCard';
import { CancelBookingDialog } from '@/components/CancelBookingDialog';
import { fetchAdmin, showApiError } from '@/lib/api';
import { validateGuildMember, type ValidationErrors } from '@/lib/validation';
import { toast } from 'sonner';
import type {
  GuildMember,
  FinanceAccount,
  FinanceCategory,
  PaymentOrderSummary,
  RazorpayPaymentSummary,
  RazorpayRefundSummary,
} from '@/lib/types';
import { adminPlanLabel, type AdminGuildPlan } from '@/lib/guildPlan';

interface GuildDetailResponse {
  member: GuildMember;
  payment_orders?: PaymentOrderSummary[];
  razorpay_payments?: RazorpayPaymentSummary[];
  razorpay_refunds?: RazorpayRefundSummary[];
}

export default function GuildDrawer() {
  const navigate = useNavigate();
  const { id } = useParams();
  const [m, setM] = useState<GuildMember | null>(null);
  const [initial, setInitial] = useState<GuildMember | null>(null);
  const [paymentOrders, setPaymentOrders] = useState<PaymentOrderSummary[]>([]);
  const [razorpayPayments, setRazorpayPayments] = useState<RazorpayPaymentSummary[]>([]);
  const [razorpayRefunds, setRazorpayRefunds] = useState<RazorpayRefundSummary[]>([]);
  const [cancelDialogOpen, setCancelDialogOpen] = useState(false);
  const [saving, setSaving] = useState(false);
  const [showErrors, setShowErrors] = useState(false);
  const [serverError, setServerError] = useState<string | null>(null);
  const [financeAccounts, setFinanceAccounts] = useState<FinanceAccount[]>([]);
  const [plansOnSale, setPlansOnSale] = useState<AdminGuildPlan[]>([]);

  const loadDetail = useCallback(() => {
    if (!id) return;
    fetchAdmin<GuildDetailResponse>(`/api/admin/guild-members/${id}`)
      .then((r) => {
        setM(r.member);
        setInitial(r.member);
        setPaymentOrders(r.payment_orders || []);
        setRazorpayPayments(r.razorpay_payments || []);
        setRazorpayRefunds(r.razorpay_refunds || []);
      })
      .catch(showApiError);
  }, [id]);

  useEffect(() => {
    loadDetail();
  }, [loadDetail]);

  useEffect(() => {
    fetchAdmin<{ plans: AdminGuildPlan[] }>('/api/admin/guild-plans')
      .then((r) => setPlansOnSale(r.plans.filter((p) => p.kind === 'member' && p.on_sale)))
      .catch(showApiError);
  }, []);

  useEffect(() => {
    fetchAdmin<{ accounts: FinanceAccount[]; categories: FinanceCategory[] }>('/api/admin/finance/bootstrap')
      .then((data) => setFinanceAccounts(data.accounts))
      .catch(showApiError);
  }, []);

  const errors: ValidationErrors = useMemo(() => validateGuildMember({
    tier: m?.tier,
    amount: m?.amount,
    status: m?.status,
    starts_at: m?.starts_at,
    expires_at: m?.expires_at,
    plus_ones_used: m?.plus_ones_used,
  }), [m]);
  const errorCount = Object.keys(errors).length;
  const dirty = useMemo(() => JSON.stringify(m) !== JSON.stringify(initial), [m, initial]);

  function close() { navigate('/people/guild'); }

  async function save() {
    if (!m) return;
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
      const payload = {
        amount: m.amount, status: m.status,
        starts_at: m.starts_at, expires_at: m.expires_at,
        plus_ones_used: m.plus_ones_used, source: m.source,
        payment_account_id: m.payment_account_id,
        paid_at: m.paid_at,
        payment_method: m.payment_method,
        // A membership's tier follows its plan, so a change goes as the plan.
        ...(m.plan_id && m.plan_id !== initial?.plan_id ? { plan_id: m.plan_id } : {}),
      };
      await fetchAdmin(`/api/admin/guild-members/${m.id}`, { method: 'PATCH', body: JSON.stringify(payload) });
      toast.success('Guild member updated');
      navigate('/people/guild');
    } catch (err) {
      setServerError(err instanceof Error ? err.message : 'Something went wrong.');
    } finally {
      setSaving(false);
    }
  }

  function set<K extends keyof GuildMember>(k: K, v: GuildMember[K]) {
    setM((x) => x ? { ...x, [k]: v } : x);
  }

  function field(key: string, label: string, control: React.ReactNode) {
    const err = showErrors ? errors[key] : undefined;
    return (
      <div id={`field-${key}`} className="min-w-0 space-y-1">
        <Label className={err ? 'text-destructive' : undefined}>{label}</Label>
        {control}
        {err && <div className="text-xs text-destructive mt-1">{err}</div>}
      </div>
    );
  }

  const isLockedRazorpay =
    initial?.payment_provider === 'razorpay'
    && initial?.status === 'paid'
    && !!initial?.razorpay_payment_id;
  const capturedPayment = razorpayPayments.find((p) => p.status === 'captured' || p.status === 'refunded') ?? null;
  const emailInfo = useMemo(
    () => (m && m.email_status ? resolveEmailStatus({
      email_status: m.email_status,
      email: m.user_email,
      email_sent_at: m.email_sent_at,
      email_error: m.email_error,
      created_at: m.created_at || m.starts_at,
    }) : null),
    [m],
  );

  return (
    <FormDrawer
      open
      title="Edit guild member"
      dirty={dirty}
      saving={saving}
      onCancel={close}
      onSave={save}
      errorCount={showErrors ? errorCount : 0}
      errorMessage={serverError}
    >
      {!m ? <p>Loading…</p> : (
        <div className="space-y-3">
          <div className="rounded-md bg-muted/40 p-3 text-sm">
            <div><span className="text-muted-foreground">Name:</span> {m.user_name || '—'}</div>
            <div><span className="text-muted-foreground">Phone:</span> {m.user_phone}</div>
            <div><span className="text-muted-foreground">Email:</span> {m.user_email || '—'}</div>
            <Link to={`/people/${m.user_id}`} className="text-xs underline mt-1 inline-block">Open person profile</Link>
          </div>
          {emailInfo && (
            <div className="flex items-start gap-2 rounded-md border bg-muted/30 px-3 py-2 text-xs">
              <EmailStatusIcon
                status={m.email_status}
                email={m.user_email}
                sentAt={m.email_sent_at}
                error={m.email_error}
                createdAt={m.created_at || m.starts_at}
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
            entityType="guild"
            entityId={m.id}
            customerName={m.user_name || m.user_phone}
            customerEmail={m.user_email}
            itemLabel={`Guild Path — ${m.plan?.name || (m.tier.charAt(0).toUpperCase() + m.tier.slice(1))}`}
            status={initial?.status ?? m.status}
            baseAmountInr={m.amount}
            paymentProvider={m.payment_provider}
            paymentExpiresAt={m.payment_expires_at}
            orders={paymentOrders}
            payments={razorpayPayments}
            refunds={razorpayRefunds}
            isGuest={false}
            onChanged={loadDetail}
          />

          {m.source === 'community_host' ? (
            <div id="field-tier" className="rounded-md border bg-muted/30 p-3 text-sm">
              <div className="font-medium">Plan: Community host perk</div>
              <div className="text-xs text-muted-foreground mt-1">
                Hosts get this free. Change it from Community hosts.
              </div>
            </div>
          ) : field('tier', 'Plan', (
            <>
              <Select
                value={m.plan_id ?? ''}
                onValueChange={(planId) => {
                  const plan = plansOnSale.find((p) => p.id === planId) ?? (initial?.plan?.id === planId ? initial.plan : null);
                  if (!plan) return;
                  setM((current) => current ? { ...current, plan_id: plan.id, plan, tier: plan.tier } : current);
                }}
              >
                <SelectTrigger aria-label="Plan"><SelectValue placeholder="Pick a plan" /></SelectTrigger>
                <SelectContent>
                  {initial?.plan && !initial.plan.on_sale && (
                    <SelectItem value={initial.plan.id}>{adminPlanLabel(initial.plan)}</SelectItem>
                  )}
                  {plansOnSale.map((p) => (
                    <SelectItem key={p.id} value={p.id}>{adminPlanLabel(p)}</SelectItem>
                  ))}
                </SelectContent>
              </Select>
              {initial?.plan && !initial.plan.on_sale && m.plan_id === initial.plan.id && (
                <div className="text-xs text-muted-foreground mt-1">
                  An older version of this plan — its terms are honoured until the membership ends.
                </div>
              )}
              {m.plan_id !== initial?.plan_id && (
                <div className="text-xs text-muted-foreground mt-1">
                  They'll get this plan's benefits from now on. Check the amount and expiry below.
                </div>
              )}
            </>
          ))}
          {field('status', 'Status', (
            <Select
              value={m.status}
              onValueChange={(v) => {
                const status = v as GuildMember['status'];
                if (status === 'cancelled' && initial?.status !== 'cancelled') {
                  setCancelDialogOpen(true);
                  return;
                }
                setM((current) => {
                  if (!current) return current;
                  if (status !== 'paid' || current.status === 'paid' || current.amount <= 0) {
                    return { ...current, status };
                  }
                  const remembered = localStorage.getItem('admin.finance.lastAccountId');
                  const account = financeAccounts.find((item) => item.is_active && item.id === remembered)
                    || financeAccounts.find((item) => item.is_active && item.is_default);
                  return {
                    ...current,
                    status,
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
                <SelectItem value="paid">Paid</SelectItem>
                <SelectItem value="cancelled">Cancelled</SelectItem>
              </SelectContent>
            </Select>
          ))}
          {!isLockedRazorpay && m.status === 'paid' && m.amount > 0 && (
            <div className="rounded-md border bg-muted/30 p-3">
              <div className="text-sm font-medium mb-2">Payment details</div>
              <PaymentDetailsFields
                accounts={financeAccounts}
                value={{
                  payment_account_id: m.payment_account_id || '',
                  paid_at: m.paid_at?.slice(0, 10) || '',
                  payment_method: m.payment_method || 'upi',
                }}
                onChange={(value) => {
                  setM((current) => current ? { ...current, ...value } : current);
                  if (value.payment_account_id) {
                    localStorage.setItem('admin.finance.lastAccountId', value.payment_account_id);
                  }
                }}
              />
            </div>
          )}
          {isLockedRazorpay && (
            <p className="text-xs text-muted-foreground">
              Amount and payment details are locked to the verified Razorpay transaction. Use <strong>Cancel membership</strong> or <strong>Issue Razorpay refund</strong> to return funds.
            </p>
          )}
          {m.never_expires && (
            <div className="text-xs rounded-md bg-accent/10 border border-accent/30 p-2">
              This is a community host's free membership — it never expires. The expiry
              below holds a placeholder date; changing it will make the membership lapse.
            </div>
          )}
          <div className="grid grid-cols-2 gap-3">
            {field('starts_at', 'Starts at', (
              <Input type="date" value={m.starts_at} onChange={(e) => set('starts_at', e.target.value)} />
            ))}
            {field('expires_at', m.never_expires ? 'Expires at (never)' : 'Expires at', (
              <Input type="date" value={m.expires_at} onChange={(e) => set('expires_at', e.target.value)} />
            ))}
            {field('amount', 'Amount (₹)', (
              <NumberInput
                value={m.amount}
                onChange={(n) => set('amount', n ?? 0)}
                allowRupees
                disabled={isLockedRazorpay}
                aria-label="Amount"
              />
            ))}
            {m.plan?.tag_along_kind !== 'second_seat' && field(
              'plus_ones_used',
              m.plan ? `Tag-alongs used (of ${m.plan.tag_along_seats})` : 'Tag-alongs used',
              (
                <NumberInput
                  value={m.plus_ones_used}
                  onChange={(n) => set('plus_ones_used', n ?? 0)}
                  aria-label="Tag-alongs used"
                />
              ),
            )}
          </div>

          {initial && initial.status !== 'cancelled' && (
            <div className="border-t pt-3 flex items-center justify-between gap-2">
              <div className="text-xs text-muted-foreground">
                Cancel this membership with BGC credit{m.razorpay_payment_id ? ', Razorpay refund,' : ''} or no refund.
              </div>
              <Button type="button" variant="destructive" size="sm" onClick={() => setCancelDialogOpen(true)}>
                Cancel membership…
              </Button>
            </div>
          )}

          <CancelBookingDialog
            open={cancelDialogOpen}
            entityType="guild"
            entityId={m.id}
            customerName={m.user_name || m.user_phone}
            itemLabel={`Guild Path — ${m.tier.charAt(0).toUpperCase() + m.tier.slice(1)}`}
            isPaid={initial?.status === 'paid'}
            baseAmountInr={m.amount}
            creditsAppliedInr={m.credits_applied || 0}
            convenienceFeePaise={m.convenience_fee_paise}
            razorpayPaymentId={m.razorpay_payment_id}
            capturedAmountPaise={capturedPayment?.amount_paise}
            alreadyRefundedPaise={capturedPayment?.amount_refunded_paise ?? m.refunded_amount_paise ?? 0}
            allowRazorpayRefund
            onClose={() => setCancelDialogOpen(false)}
            onCancelled={loadDetail}
          />
        </div>
      )}
    </FormDrawer>
  );
}
