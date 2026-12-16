import { useCallback, useEffect, useMemo, useState } from 'react';
import { useNavigate, useParams, Link } from 'react-router-dom';
import { ArrowUpRight } from 'lucide-react';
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
import { InitialsAvatar, StatusChip } from '@/components/fr';
import { fetchAdmin, showApiError } from '@/lib/api';
import { formatPhoneDisplay } from '@/lib/whatsapp';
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
      toast.success('Membership updated');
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

  function field(key: string, label: string, control: React.ReactNode, hint?: string) {
    const err = showErrors ? errors[key] : undefined;
    return (
      <div id={`field-${key}`} className="min-w-0 space-y-1.5">
        <Label className={err ? 'text-[#991B1B]' : undefined}>{label}</Label>
        {control}
        {hint && !err && <div className="text-[13px] text-[#5E574C] leading-snug">{hint}</div>}
        {err && <div className="text-[13px] text-[#991B1B]">{err}</div>}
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

  const planTitle = m
    ? m.source === 'community_host'
      ? 'Community host perk'
      : m.plan?.name || (m.tier.charAt(0).toUpperCase() + m.tier.slice(1))
    : undefined;

  return (
    <FormDrawer
      open
      title="Edit membership"
      subtitle={m ? `${m.user_name || formatPhoneDisplay(m.user_phone)} · ${planTitle}` : undefined}
      dirty={dirty}
      saving={saving}
      saveLabel="Save changes"
      onCancel={close}
      onSave={save}
      errorCount={showErrors ? errorCount : 0}
      errorMessage={serverError}
    >
      {!m ? (
        <div className="space-y-3">
          <div className="h-20 fr-card animate-pulse" />
          <div className="h-32 fr-card animate-pulse" />
        </div>
      ) : (
        <div className="space-y-6 pb-2">
          {/* MEMBER HEADER CARD */}
          <div className="fr-card p-4 space-y-3">
            <div className="flex items-start justify-between gap-3">
              <div className="flex items-center gap-3 min-w-0">
                <InitialsAvatar name={m.user_name || m.user_phone} tone="auto" size="md" />
                <div className="min-w-0">
                  <div className="sg text-[18px] font-bold text-[#1A1A1A] truncate">
                    {m.user_name || 'Unnamed member'}
                  </div>
                  <div className="text-[14px] text-[#5E574C] truncate">
                    {formatPhoneDisplay(m.user_phone)}
                    {m.user_email ? ` · ${m.user_email}` : ''}
                  </div>
                </div>
              </div>
              <StatusChip
                tone={m.status === 'paid' ? 'confirmed' : m.status === 'cancelled' ? 'cancelled' : 'pending'}
                className="capitalize shrink-0"
              >
                {m.status}
              </StatusChip>
            </div>
            <div className="pt-2.5 border-t border-[#F0E8DC] flex items-center justify-between gap-2">
              <span className="inline-flex items-center gap-1.5 text-[13px] font-semibold text-[#1A1A1A]">
                {m.plan?.color && (
                  <span
                    className="size-2.5 rounded-full shrink-0"
                    style={{ background: m.plan.color }}
                  />
                )}
                {planTitle}
              </span>
              <Link
                to={`/people/${m.user_id}`}
                className="inline-flex items-center gap-1 text-[13px] font-semibold text-[#1A1A1A] underline underline-offset-4 hover:text-black"
              >
                Open profile <ArrowUpRight className="h-3.5 w-3.5" />
              </Link>
            </div>
          </div>

          {emailInfo && (
            <div className="fr-card px-3.5 py-2.5 flex items-start gap-2.5 text-[13px]">
              <EmailStatusIcon
                status={m.email_status}
                email={m.user_email}
                sentAt={m.email_sent_at}
                error={m.email_error}
                createdAt={m.created_at || m.starts_at}
              />
              <div className="min-w-0 pt-0.5">
                <div className="font-semibold text-[#1A1A1A]">{emailInfo.label}</div>
                {emailInfo.detail && (
                  <div className={emailInfo.state === 'failed' ? 'text-[#991B1B] break-words' : 'text-[#5E574C]'}>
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

          {/* PLAN & STATUS */}
          <section className="space-y-3.5 pt-2">
            <h2 className="fr-lbl">Plan &amp; status</h2>

            {m.source === 'community_host' ? (
              <div id="field-tier" className="fr-card-teal p-3.5 text-[14px]">
                <div className="font-semibold text-[#1F5048]">Community host perk</div>
                <div className="text-[13px] text-[#2D6E64] mt-0.5">
                  Hosts keep this free. Manage host status on the Community hosts page.
                </div>
              </div>
            ) : field(
              'tier',
              'Plan',
              (
                <Select
                  value={m.plan_id ?? ''}
                  onValueChange={(planId) => {
                    const plan = plansOnSale.find((p) => p.id === planId) ?? (initial?.plan?.id === planId ? initial.plan : null);
                    if (!plan) return;
                    setM((current) => current ? { ...current, plan_id: plan.id, plan, tier: plan.tier } : current);
                  }}
                >
                  <SelectTrigger aria-label="Plan" className="h-11">
                    <SelectValue placeholder="Pick a plan" />
                  </SelectTrigger>
                  <SelectContent>
                    {initial?.plan && !initial.plan.on_sale && (
                      <SelectItem value={initial.plan.id}>{adminPlanLabel(initial.plan)}</SelectItem>
                    )}
                    {plansOnSale.map((p) => (
                      <SelectItem key={p.id} value={p.id}>{adminPlanLabel(p)}</SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              ),
              m.plan_id !== initial?.plan_id
                ? "They'll get this plan's benefits from now on. Check the amount and end date below."
                : initial?.plan && !initial.plan.on_sale && m.plan_id === initial.plan.id
                  ? 'An older version of this plan — its terms are honoured until the membership ends.'
                  : undefined,
            )}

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
                <SelectTrigger className="h-11"><SelectValue /></SelectTrigger>
                <SelectContent>
                  {!isLockedRazorpay && <SelectItem value="pending">Pending</SelectItem>}
                  <SelectItem value="paid">Paid</SelectItem>
                  <SelectItem value="cancelled">Cancelled</SelectItem>
                </SelectContent>
              </Select>
            ))}

            {!isLockedRazorpay && m.status === 'paid' && m.amount > 0 && (
              <div className="fr-card p-3.5 space-y-2.5">
                <div className="fr-lbl">Payment details</div>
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
              <p className="text-[13px] text-[#5E574C] leading-snug">
                Amount is locked to the verified Razorpay payment. Use <strong>Cancel membership</strong> or <strong>Issue Razorpay refund</strong> to return funds.
              </p>
            )}
          </section>

          {/* DATES & USAGE */}
          <section className="space-y-3.5 pt-5 border-t border-[#E8DECF]">
            <h2 className="fr-lbl">Dates &amp; usage</h2>

            {m.never_expires && (
              <div className="fr-card-teal p-3 text-[13px] text-[#1F5048]">
                This community host perk never ends. The end date below is just a placeholder — changing it will make the perk lapse.
              </div>
            )}

            <div className="grid grid-cols-2 gap-3">
              {field('starts_at', 'Starts', (
                <Input
                  type="date"
                  value={m.starts_at}
                  onChange={(e) => set('starts_at', e.target.value)}
                  className="h-11 text-sm"
                />
              ))}
              {field('expires_at', m.never_expires ? 'Ends (never)' : 'Ends', (
                <Input
                  type="date"
                  value={m.expires_at}
                  onChange={(e) => set('expires_at', e.target.value)}
                  className="h-11 text-sm"
                />
              ))}
              {field('amount', 'Amount (₹)', (
                <NumberInput
                  value={m.amount}
                  onChange={(n) => set('amount', n ?? 0)}
                  allowRupees
                  disabled={isLockedRazorpay}
                  aria-label="Amount"
                  className="h-11"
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
                    className="h-11"
                  />
                ),
              )}
            </div>
          </section>

          {/* CANCEL */}
          {initial && initial.status !== 'cancelled' && (
            <section className="space-y-3 pt-5 border-t border-[#E8DECF]">
              <h2 className="fr-lbl">Cancel membership</h2>
              <div className="fr-card border-[#E9B4B4] p-4 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                <p className="text-[14px] text-[#3B362F] leading-snug">
                  Stop this membership and return funds as BGC credit{m.razorpay_payment_id ? ', a Razorpay refund,' : ''} or no refund.
                </p>
                <Button
                  type="button"
                  variant="destructive"
                  size="sm"
                  className="shrink-0 self-start sm:self-center"
                  onClick={() => setCancelDialogOpen(true)}
                >
                  Cancel membership…
                </Button>
              </div>
            </section>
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
