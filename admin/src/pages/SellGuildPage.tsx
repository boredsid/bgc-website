import { useEffect, useMemo, useRef, useState } from 'react';
import { useNavigate, useSearchParams } from 'react-router-dom';
import { MessageCircle } from 'lucide-react';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Switch } from '@/components/ui/switch';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { FormDrawer } from '@/components/FormDrawer';
import { PaymentDetailsFields, type PaymentDetailsValue } from '@/components/PaymentDetailsFields';
import { InitialsAvatar, StatusChip } from '@/components/fr';
import { fetchAdmin, showApiError } from '@/lib/api';
import { parsePhone } from '@/lib/validation';
import { membershipExpiry } from '@/lib/guildTerm';
import { whatsappDirectUrl } from '@/lib/whatsapp';
import { toast } from 'sonner';
import {
  GUILD_TIERS,
  formatShortIstDate,
  promoOverlayForPlan,
  todayIstYmd,
  type AdminGuildPlan,
  type AdminGuildPromo,
} from '@/lib/guildPlan';
import type { FinanceAccount, FinanceCategory } from '@/lib/types';

interface PhoneLookup {
  user: { found: boolean; name: string | null; email: string | null };
  membership?: { isMember: boolean; tier: string | null; label?: string | null };
  credit_balance?: number;
}

function planBenefitsLine(p: AdminGuildPlan): string {
  const parts: string[] = [];
  if (p.event_discount_percent === 100) parts.push('Free events');
  else if (p.event_discount_percent > 0) parts.push(`${p.event_discount_percent}% off events`);

  if (p.tag_along_kind === 'second_seat' && p.tag_along_percent) {
    parts.push(`${p.tag_along_percent}% off a 2nd seat`);
  } else if (p.tag_along_seats > 0) {
    parts.push(`${p.tag_along_seats} tag-along${p.tag_along_seats === 1 ? '' : 's'}`);
  } else {
    parts.push('no tag-alongs');
  }

  if (p.replay_discount_percent === 100) parts.push('REPLAY free');
  else if (p.replay_discount_percent > 0) parts.push(`${p.replay_discount_percent}% off REPLAY`);

  return parts.join(' · ');
}

function niceDate(ymd: string): string {
  if (!ymd) return '—';
  const d = new Date(`${ymd}T00:00:00+05:30`);
  if (Number.isNaN(d.getTime())) return ymd;
  return d.toLocaleDateString('en-IN', { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'Asia/Kolkata' });
}

export default function SellGuildPage() {
  const navigate = useNavigate();
  const [searchParams] = useSearchParams();
  const [plans, setPlans] = useState<AdminGuildPlan[]>([]);
  const [activePromo, setActivePromo] = useState<AdminGuildPromo | null>(null);
  const [applyPromo, setApplyPromo] = useState(true);
  const [planId, setPlanId] = useState('');
  const [phone, setPhone] = useState(() => searchParams.get('phone') || '');
  const [name, setName] = useState('');
  const [email, setEmail] = useState('');
  const [lookup, setLookup] = useState<PhoneLookup | null>(null);
  const [startsAt, setStartsAt] = useState(() => todayIstYmd());
  const startEditedRef = useRef(false);
  const [payMode, setPayMode] = useState<'razorpay_link' | 'paid_upi'>('razorpay_link');
  const [financeAccounts, setFinanceAccounts] = useState<FinanceAccount[]>([]);
  const [paymentDetails, setPaymentDetails] = useState<PaymentDetailsValue>({
    payment_account_id: '',
    paid_at: new Date().toISOString().slice(0, 10),
    payment_method: 'upi',
  });
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [createdLink, setCreatedLink] = useState<{ url: string; amount: number; planName: string } | null>(null);
  const autoLookedUp = useRef(false);

  useEffect(() => {
    fetchAdmin<{ plans: AdminGuildPlan[] }>('/api/admin/guild-plans')
      .then((r) => {
        const onSale = r.plans
          .filter((p) => p.kind === 'member' && p.on_sale)
          .sort((a, b) => GUILD_TIERS.indexOf(a.tier) - GUILD_TIERS.indexOf(b.tier));
        setPlans(onSale);
        const preferred = onSale.find((p) => p.tier === 'pathfinder') ?? onSale[0];
        if (preferred) setPlanId(preferred.id);
      })
      .catch(showApiError);

    fetchAdmin<{ active_promo: AdminGuildPromo | null }>('/api/admin/guild-promos')
      .then((r) => {
        const promo = r.active_promo ?? null;
        setActivePromo(promo);
        const today = todayIstYmd();
        if (promo?.membership_starts_at && promo.membership_starts_at > today && !startEditedRef.current) {
          setStartsAt(promo.membership_starts_at);
        }
      })
      .catch(() => {});

    fetchAdmin<{ accounts: FinanceAccount[]; categories: FinanceCategory[] }>('/api/admin/finance/bootstrap')
      .then((data) => {
        setFinanceAccounts(data.accounts);
        const remembered = localStorage.getItem('admin.finance.lastAccountId');
        const account = data.accounts.find((item) => item.is_active && item.id === remembered)
          || data.accounts.find((item) => item.is_active && item.is_default);
        if (account) {
          setPaymentDetails((curr) => ({ ...curr, payment_account_id: account.id }));
        }
      })
      .catch(() => {});
  }, []);

  async function lookupPhone(raw: string) {
    const digits = parsePhone(raw);
    if (digits.length !== 10) return;
    try {
      const r = await fetchAdmin<PhoneLookup>('/api/admin/lookup-phone', {
        method: 'POST',
        body: JSON.stringify({ phone: digits }),
      });
      setLookup(r);
      if (r.user.found) {
        if (r.user.name && !name) setName(r.user.name);
        if (r.user.email && !email) setEmail(r.user.email);
      }
    } catch (e) {
      showApiError(e);
    }
  }

  useEffect(() => {
    if (autoLookedUp.current) return;
    if (parsePhone(phone).length === 10) {
      autoLookedUp.current = true;
      lookupPhone(phone);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [phone]);

  const selectedPlan = useMemo(() => plans.find((p) => p.id === planId) ?? null, [plans, planId]);
  const effectivePromo = applyPromo ? activePromo : null;
  const selectedOverlay = useMemo(
    () => (selectedPlan ? promoOverlayForPlan(selectedPlan, effectivePromo) : null),
    [selectedPlan, effectivePromo],
  );
  const effectivePlanPrice = selectedOverlay ? selectedOverlay.price_inr : (selectedPlan?.price_inr ?? 0);
  const computedEnd = useMemo(() => {
    if (!selectedPlan || !selectedPlan.term_months) return '';
    return membershipExpiry(startsAt, selectedPlan.term_months) || '';
  }, [startsAt, selectedPlan]);

  const creditAvailable = lookup?.credit_balance ?? 0;
  const amountAfterCredit = selectedPlan ? Math.max(0, effectivePlanPrice - creditAvailable) : 0;
  const firstName = (name.trim().split(/\s+/)[0]) || 'them';

  async function submit() {
    const digits = parsePhone(phone);
    if (digits.length !== 10) {
      setError('Enter a 10-digit mobile number.');
      return;
    }
    if (!name.trim()) {
      setError('Enter their name.');
      return;
    }
    if (!selectedPlan) {
      setError('Pick a Guild plan.');
      return;
    }
    if (payMode === 'paid_upi' && amountAfterCredit > 0 && !paymentDetails.payment_account_id) {
      setError('Pick the finance account that received this payment.');
      return;
    }
    setSaving(true);
    setError(null);
    try {
      const res = await fetchAdmin<{
        member: { id: string; amount: number };
        payment_link_url?: string | null;
      }>('/api/admin/guild-members', {
        method: 'POST',
        body: JSON.stringify({
          phone: digits,
          name: name.trim(),
          email: email.trim() || null,
          plan_id: selectedPlan.id,
          starts_at: startsAt,
          apply_promo: applyPromo,
          status: payMode === 'paid_upi' ? 'paid' : 'pending',
          create_payment_link: payMode === 'razorpay_link',
          ...(payMode === 'paid_upi' ? paymentDetails : {}),
        }),
      });
      if (res.payment_link_url) {
        toast.success('Membership created with Razorpay payment link');
        setCreatedLink({
          url: res.payment_link_url,
          amount: res.member.amount,
          planName: selectedPlan.name,
        });
        return;
      }
      toast.success(`${selectedPlan.name} membership saved for ${name.trim()}`);
      navigate('/people/guild');
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Could not save membership.');
    } finally {
      setSaving(false);
    }
  }

  const saveLabel = selectedPlan
    ? payMode === 'razorpay_link' && amountAfterCredit > 0
      ? `Send ${firstName} a ₹${amountAfterCredit.toLocaleString('en-IN')} link`
      : `Confirm ${selectedPlan.name} membership`
    : 'Save membership';

  const waShareMsg = createdLink
    ? `Hi ${name || 'there'}! Here is your BGC Guild (${createdLink.planName}) payment link${createdLink.amount > 0 ? ` for ₹${createdLink.amount.toLocaleString('en-IN')}` : ''}: ${createdLink.url}`
    : '';
  const waHref = phone ? whatsappDirectUrl(phone, waShareMsg) : null;

  return (
    <FormDrawer
      open
      title="Sell a membership"
      subtitle="Pick a person and plan — store credit applies automatically"
      dirty={!!(phone || name)}
      saving={saving}
      saveLabel={saveLabel}
      onCancel={() => navigate('/people/guild')}
      onSave={submit}
      errorMessage={error}
    >
      <div className="space-y-4">
        <div className="space-y-1.5">
          <Label htmlFor="sell-guild-phone">Phone number</Label>
          <Input
            id="sell-guild-phone"
            type="tel"
            value={phone}
            onChange={(e) => setPhone(e.target.value)}
            onBlur={() => lookupPhone(phone)}
            placeholder="10-digit mobile number"
            className="h-11 text-base"
          />
        </div>

        {lookup?.user.found && (
          <div className="fr-card-teal p-3.5 flex items-center gap-3">
            <InitialsAvatar name={lookup.user.name || phone} tone="teal" size="md" />
            <div className="min-w-0">
              <div className="font-semibold text-[#1A1A1A] truncate">{lookup.user.name || 'Known player'}</div>
              <div className="text-xs text-[#2D6E64]">
                {lookup.membership?.isMember
                  ? `Currently on ${lookup.membership.label || lookup.membership.tier}`
                  : 'No Guild yet'}
                {creditAvailable > 0 ? ` · ₹${creditAvailable.toLocaleString('en-IN')} credit will auto-apply` : ''}
              </div>
            </div>
          </div>
        )}

        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
          <div className="space-y-1.5">
            <Label htmlFor="sell-guild-name">Name</Label>
            <Input id="sell-guild-name" value={name} onChange={(e) => setName(e.target.value)} className="h-11" />
          </div>
          <div className="space-y-1.5">
            <Label htmlFor="sell-guild-email">Email (optional)</Label>
            <Input id="sell-guild-email" value={email} onChange={(e) => setEmail(e.target.value)} className="h-11" />
          </div>
        </div>

        {activePromo && (
          <div className="rounded-2xl border border-[#1A1A1A] bg-[#FFF4E0] p-3.5 flex items-center justify-between gap-3">
            <div className="min-w-0">
              <div className="font-semibold text-sm text-[#1A1A1A]">{activePromo.name} is live</div>
              <div className="text-xs text-[#5E574C] mt-0.5">{activePromo.banner_preview}</div>
            </div>
            <Switch
              id="sell-apply-promo"
              aria-label={`Apply ${activePromo.name}`}
              checked={applyPromo}
              onCheckedChange={(on) => {
                setApplyPromo(on);
                if (!startEditedRef.current) {
                  const today = todayIstYmd();
                  setStartsAt(
                    on && activePromo.membership_starts_at && activePromo.membership_starts_at > today
                      ? activePromo.membership_starts_at
                      : today,
                  );
                }
              }}
            />
          </div>
        )}

        {/* Plan radio cards */}
        <div className="space-y-2">
          <Label>Plan</Label>
          {plans.length === 0 ? (
            <div className="text-sm text-[#5E574C]">Loading plans…</div>
          ) : (
            <div className="space-y-2">
              {plans.map((p) => {
                const selected = p.id === planId;
                const overlay = promoOverlayForPlan(p, effectivePromo);
                const priceToShow = overlay ? overlay.price_inr : p.price_inr;
                return (
                  <button
                    key={p.id}
                    type="button"
                    role="radio"
                    aria-checked={selected}
                    onClick={() => setPlanId(p.id)}
                    className={`w-full text-left rounded-2xl border p-3.5 flex items-center gap-3 transition-colors ${
                      selected
                        ? 'bg-[#FBF7F1] border-[#1A1A1A] ring-1 ring-[#1A1A1A]'
                        : 'bg-white border-[#E5DACB] hover:border-[#CDBFA9]'
                    }`}
                  >
                    <span className="w-5 h-5 rounded-full border-2 border-[#1A1A1A] flex items-center justify-center shrink-0">
                      {selected && <span className="w-2.5 h-2.5 rounded-full bg-[#1A1A1A]" />}
                    </span>
                    <span
                      className="w-2 self-stretch rounded-full shrink-0"
                      style={{ background: p.color || '#E3D8C6' }}
                    />
                    <div className="min-w-0 flex-1">
                      <div className="flex items-center gap-2 flex-wrap">
                        <span className="font-bold text-[16px] text-[#1A1A1A]">{p.name}</span>
                        {overlay?.discount_label && (
                          <StatusChip tone="confirmed" className="text-[11px]">{overlay.discount_label}</StatusChip>
                        )}
                        {p.badge && <StatusChip tone="neutral" className="text-[11px]">{p.badge}</StatusChip>}
                      </div>
                      <div className="text-xs text-[#5E574C] mt-0.5">{planBenefitsLine(p)}</div>
                    </div>
                    <div className="text-right shrink-0">
                      <div className="flex items-baseline justify-end gap-1.5">
                        {overlay?.original_price_inr !== null && overlay?.original_price_inr !== undefined && (
                          <span className="text-xs line-through text-[#5E574C] tabular-nums">
                            ₹{overlay.original_price_inr.toLocaleString('en-IN')}
                          </span>
                        )}
                        <span className="sg text-[18px] font-bold text-[#1A1A1A] tabular-nums">
                          ₹{priceToShow.toLocaleString('en-IN')}
                        </span>
                      </div>
                      <div className="text-xs text-[#5E574C]">
                        {p.term_months} month{p.term_months === 1 ? '' : 's'}
                      </div>
                    </div>
                  </button>
                );
              })}
            </div>
          )}
          {selectedPlan?.seat_discount_cap_inr && (
            <p className="text-xs text-[#5E574C]">
              Covers up to ₹{selectedPlan.seat_discount_cap_inr.toLocaleString('en-IN')} per ticket.
            </p>
          )}
        </div>

        {/* Starts / Ends */}
        <div className="space-y-1.5">
          <Label htmlFor="sell-guild-start">Starts</Label>
          <Input
            id="sell-guild-start"
            type="date"
            value={startsAt}
            onChange={(e) => {
              startEditedRef.current = true;
              setStartsAt(e.target.value);
            }}
            className="h-11 bg-white border-[#CDBFA9]"
          />
          {computedEnd && (
            <p className="text-xs text-[#5E574C]">
              Ends {niceDate(computedEnd)}
              {effectivePromo?.membership_starts_at && startsAt === effectivePromo.membership_starts_at
                ? ` · pre-filled from ${effectivePromo.name} (${formatShortIstDate(startsAt)})`
                : ''}
            </p>
          )}
        </div>

        {/* Payment method */}
        <div className="space-y-2">
          <Label>How is {firstName} paying?</Label>
          <div className="grid grid-cols-2 gap-2.5">
            <button
              type="button"
              role="radio"
              aria-checked={payMode === 'razorpay_link'}
              onClick={() => setPayMode('razorpay_link')}
              className={`rounded-2xl border p-3 flex items-center gap-2.5 text-sm font-semibold transition-colors ${
                payMode === 'razorpay_link'
                  ? 'bg-[#FBF7F1] border-[#1A1A1A] ring-1 ring-[#1A1A1A]'
                  : 'bg-white border-[#E5DACB] hover:border-[#CDBFA9]'
              }`}
            >
              <span className="w-5 h-5 rounded-full border-2 border-[#1A1A1A] flex items-center justify-center shrink-0">
                {payMode === 'razorpay_link' && <span className="w-2.5 h-2.5 rounded-full bg-[#1A1A1A]" />}
              </span>
              Razorpay link
            </button>
            <button
              type="button"
              role="radio"
              aria-checked={payMode === 'paid_upi'}
              onClick={() => setPayMode('paid_upi')}
              className={`rounded-2xl border p-3 flex items-center gap-2.5 text-sm font-semibold transition-colors ${
                payMode === 'paid_upi'
                  ? 'bg-[#FBF7F1] border-[#1A1A1A] ring-1 ring-[#1A1A1A]'
                  : 'bg-white border-[#E5DACB] hover:border-[#CDBFA9]'
              }`}
            >
              <span className="w-5 h-5 rounded-full border-2 border-[#1A1A1A] flex items-center justify-center shrink-0">
                {payMode === 'paid_upi' && <span className="w-2.5 h-2.5 rounded-full bg-[#1A1A1A]" />}
              </span>
              Paid by UPI
            </button>
          </div>
          <p className="text-xs text-[#5E574C]">
            The link is valid for 24 hours. Paid by UPI is rare now.
          </p>

          {payMode === 'paid_upi' && amountAfterCredit > 0 && (
            <div className="rounded-2xl border border-[#E5DACB] bg-[#F5EFE5]/60 p-3.5 mt-2">
              <div className="text-sm font-semibold text-[#1A1A1A] mb-2">Payment details</div>
              <PaymentDetailsFields
                accounts={financeAccounts}
                value={paymentDetails}
                onChange={(next) => {
                  setPaymentDetails(next);
                  if (next.payment_account_id) {
                    localStorage.setItem('admin.finance.lastAccountId', next.payment_account_id);
                  }
                }}
              />
            </div>
          )}
        </div>
      </div>

      <Dialog open={!!createdLink} onOpenChange={(o) => { if (!o) { setCreatedLink(null); navigate('/people/guild'); } }}>
        <DialogContent className="bg-[#FFF8F0] border-[#E5DACB]">
          <DialogHeader>
            <DialogTitle className="sg">Guild payment link ready</DialogTitle>
          </DialogHeader>
          <div className="space-y-3 text-sm">
            <p className="text-[#5E574C]">
              Send this 24-hour Razorpay link to <strong className="text-[#1A1A1A]">{name}</strong> for{' '}
              <strong className="text-[#1A1A1A]">{createdLink?.planName}</strong>
              {createdLink && createdLink.amount > 0 ? ` (₹${createdLink.amount.toLocaleString('en-IN')})` : ''}:
            </p>
            <div className="rounded-xl border border-[#E5DACB] bg-white p-3 font-mono text-xs break-all">
              {createdLink?.url}
            </div>
            <div className="flex flex-wrap gap-2">
              {waHref && (
                <a
                  href={waHref}
                  target="_blank"
                  rel="noreferrer"
                  className="inline-flex items-center gap-1.5 rounded-xl bg-[#1A1A1A] text-[#FFF8F0] px-3.5 py-2 text-sm font-semibold hover:bg-[#333333]"
                >
                  <MessageCircle className="w-4 h-4" />
                  Send on WhatsApp
                </a>
              )}
              <Button
                type="button"
                variant="outline"
                size="sm"
                onClick={() => {
                  if (!createdLink?.url) return;
                  navigator.clipboard?.writeText(createdLink.url).then(() => toast.success('Link copied'));
                }}
              >
                Copy link
              </Button>
            </div>
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={() => { setCreatedLink(null); navigate('/people/guild'); }}>
              Done
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </FormDrawer>
  );
}
