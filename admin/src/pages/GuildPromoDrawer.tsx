import { useEffect, useMemo, useState } from 'react';
import { useLocation, useNavigate, useParams } from 'react-router-dom';
import { CalendarClock, Sparkles } from 'lucide-react';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Switch } from '@/components/ui/switch';
import { FormDrawer } from '@/components/FormDrawer';
import { NumberInput } from '@/components/NumberInput';
import { GuildPlanCard } from '@/components/GuildPlanCard';
import { fetchAdmin, showApiError } from '@/lib/api';
import { istWallClock, istIso } from '@/lib/ist';
import { membershipExpiry } from '@/lib/guildTerm';
import {
  GUILD_TIERS,
  TIER_NAMES,
  formatInr,
  formatShortIstDate,
  promoBannerPreview,
  promoOverlayForPlan,
  todayIstYmd,
  type AdminGuildPlan,
  type AdminGuildPromo,
  type GuildTier,
  type PromoDiscountMode,
} from '@/lib/guildPlan';
import { toast } from 'sonner';

export interface PromoFormState {
  name: string;
  banner_text: string;
  discount_mode: PromoDiscountMode;
  discount_percent: number | null;
  tier_prices_inr: Partial<Record<GuildTier, number | null>>;
  delay_start: boolean;
  membership_starts_at: string;
  start_date: string;
  start_time: string;
  end_date: string;
  end_time: string;
  is_active: boolean;
}

function endOfMonthIst(now = new Date()): string {
  const today = todayIstYmd(now);
  const [y, m] = today.split('-').map(Number);
  const lastDay = new Date(Date.UTC(y, m, 0)).getUTCDate();
  return `${y}-${String(m).padStart(2, '0')}-${String(lastDay).padStart(2, '0')}`;
}

function firstOfNextMonthIst(now = new Date()): string {
  const today = todayIstYmd(now);
  const [y, m] = today.split('-').map(Number);
  const nextYear = m === 12 ? y + 1 : y;
  const nextMonth = m === 12 ? 1 : m + 1;
  return `${nextYear}-${String(nextMonth).padStart(2, '0')}-01`;
}

function toIstEndTimestamp(date: string, time: string): string {
  if (!date) return '';
  if (time === '23:59') return `${date}T23:59:59+05:30`;
  return istIso(date, time || '23:59');
}

function defaultForm(now = new Date()): PromoFormState {
  const wc = istWallClock(now) ?? { date: todayIstYmd(now), time: '00:00' };
  return {
    name: '',
    banner_text: '',
    discount_mode: 'percent',
    discount_percent: 20,
    tier_prices_inr: {},
    delay_start: false,
    membership_starts_at: firstOfNextMonthIst(now),
    start_date: wc.date,
    start_time: wc.time,
    end_date: endOfMonthIst(now),
    end_time: '23:59',
    is_active: true,
  };
}

function formOfPromo(p: AdminGuildPromo): PromoFormState {
  const startWc = istWallClock(p.starts_at) ?? { date: todayIstYmd(), time: '00:00' };
  const endWc = istWallClock(p.ends_at) ?? { date: endOfMonthIst(), time: '23:59' };
  return {
    name: p.name,
    banner_text: p.banner_text ?? '',
    discount_mode: p.discount_mode,
    discount_percent: p.discount_percent ?? 0,
    tier_prices_inr: { ...(p.tier_prices_inr ?? {}) },
    delay_start: Boolean(p.membership_starts_at),
    membership_starts_at: p.membership_starts_at || firstOfNextMonthIst(),
    start_date: startWc.date,
    start_time: startWc.time,
    end_date: endWc.date,
    end_time: endWc.time,
    is_active: p.is_active,
  };
}

function cleanTierPrices(raw: Partial<Record<GuildTier, number | null>>): Partial<Record<GuildTier, number>> {
  const out: Partial<Record<GuildTier, number>> = {};
  for (const tier of GUILD_TIERS) {
    const v = raw[tier];
    if (typeof v === 'number' && Number.isInteger(v)) out[tier] = v;
  }
  return out;
}

export function promoFormErrors(
  f: PromoFormState,
  onSalePlans: AdminGuildPlan[],
): Partial<Record<string, string>> {
  const e: Partial<Record<string, string>> = {};
  const trimmedName = f.name.trim();
  if (!trimmedName) e.name = 'Give this sale a short name, like "Holiday Sale".';
  else if (trimmedName.length > 60) e.name = 'Keep the name to 60 characters or fewer.';

  if (f.banner_text.trim().length > 140) {
    e.banner_text = 'Keep the banner message to 140 characters or fewer.';
  }

  if (f.discount_mode === 'percent') {
    if (
      f.discount_percent === null
      || !Number.isInteger(f.discount_percent)
      || f.discount_percent < 0
      || f.discount_percent > 99
    ) {
      e.discount_percent = 'Enter a whole percentage between 0% and 99%.';
    }
  } else {
    for (const plan of onSalePlans) {
      const val = f.tier_prices_inr[plan.tier];
      if (val === null || val === undefined) continue;
      if (!Number.isInteger(val) || val < 0 || val > 100000) {
        e[`tier_${plan.tier}`] = 'Enter whole rupees, or leave blank to keep regular price.';
      } else if (val >= plan.price_inr) {
        e[`tier_${plan.tier}`] = `Must be less than ${formatInr(plan.price_inr)}, or leave blank.`;
      }
    }
  }

  const hasDiscount = f.discount_mode === 'percent'
    ? (f.discount_percent ?? 0) > 0
    : Object.keys(cleanTierPrices(f.tier_prices_inr)).length > 0;
  if (!hasDiscount && !f.delay_start) {
    e.discount = 'Add a discount or switch on a delayed start date so this sale does something.';
  }

  if (!f.start_date) e.start_date = 'Pick when this sale starts.';
  if (!f.end_date) e.end_date = 'Pick when this sale ends.';
  if (f.start_date && f.end_date) {
    const startIso = istIso(f.start_date, f.start_time || '00:00');
    const endIso = toIstEndTimestamp(f.end_date, f.end_time || '23:59');
    if (Date.parse(endIso) <= Date.parse(startIso)) {
      e.end_date = 'The end time must be after the start time.';
    }
  }

  if (f.delay_start && !/^\d{4}-\d{2}-\d{2}$/.test(f.membership_starts_at)) {
    e.membership_starts_at = 'Pick the date when memberships should start.';
  }

  return e;
}

const PERCENT_CHIPS = [10, 15, 20, 25, 30, 0];

export default function GuildPromoDrawer({ mode }: { mode: 'create' | 'edit' }) {
  const navigate = useNavigate();
  const location = useLocation();
  const { promoId } = useParams();

  const [plans, setPlans] = useState<AdminGuildPlan[]>([]);
  const [form, setForm] = useState<PromoFormState | null>(() => (mode === 'create' ? defaultForm() : null));
  const [initial, setInitial] = useState<PromoFormState | null>(() => (mode === 'create' ? defaultForm() : null));
  const [saving, setSaving] = useState(false);
  const [showErrors, setShowErrors] = useState(false);
  const [serverError, setServerError] = useState<string | null>(null);

  const backTarget = location.pathname.startsWith('/guild/plans') ? '/guild/plans' : '/money/plans';

  useEffect(() => {
    fetchAdmin<{ plans: AdminGuildPlan[] }>('/api/admin/guild-plans')
      .then((r) => {
        const onSale = r.plans
          .filter((p) => p.kind === 'member' && p.on_sale)
          .sort((a, b) => GUILD_TIERS.indexOf(a.tier) - GUILD_TIERS.indexOf(b.tier));
        setPlans(onSale);
      })
      .catch(showApiError);

    if (mode === 'edit' && promoId) {
      fetchAdmin<{ promos: AdminGuildPromo[] }>('/api/admin/guild-promos')
        .then((r) => {
          const found = r.promos.find((p) => p.id === promoId) ?? null;
          if (!found) {
            toast.error("That sale doesn't exist anymore.");
            navigate(backTarget);
            return;
          }
          const loaded = formOfPromo(found);
          setForm(loaded);
          setInitial(loaded);
        })
        .catch(showApiError);
    }
  }, [mode, promoId, navigate, backTarget]);

  const dirty = !!form && !!initial && JSON.stringify(form) !== JSON.stringify(initial);
  const errors = useMemo(() => (form ? promoFormErrors(form, plans) : {}), [form, plans]);
  const errorCount = Object.keys(errors).length;

  function set<K extends keyof PromoFormState>(key: K, value: PromoFormState[K]) {
    setForm((curr) => (curr ? { ...curr, [key]: value } : curr));
  }

  function setTierPrice(tier: GuildTier, value: number | null) {
    setForm((curr) => (curr ? { ...curr, tier_prices_inr: { ...curr.tier_prices_inr, [tier]: value } } : curr));
  }

  const previewPromo = useMemo(() => {
    if (!form) return null;
    const startsAt = istIso(form.start_date, form.start_time || '00:00');
    const endsAt = toIstEndTimestamp(form.end_date, form.end_time || '23:59');
    return {
      name: form.name.trim() || 'Site-wide sale',
      banner_text: form.banner_text.trim() || null,
      discount_mode: form.discount_mode,
      discount_percent: form.discount_mode === 'percent' ? (form.discount_percent ?? 0) : null,
      tier_prices_inr: form.discount_mode === 'custom_prices' ? cleanTierPrices(form.tier_prices_inr) : {},
      membership_starts_at: form.delay_start && form.membership_starts_at ? form.membership_starts_at : null,
      starts_at: startsAt,
      ends_at: endsAt,
    };
  }, [form]);

  const previewBanner = useMemo(
    () => (previewPromo ? promoBannerPreview(previewPromo) : ''),
    [previewPromo],
  );

  const sampleThreeMonthEnd = useMemo(() => {
    if (!form?.delay_start || !form.membership_starts_at) return null;
    return membershipExpiry(form.membership_starts_at, 3);
  }, [form?.delay_start, form?.membership_starts_at]);

  function close() {
    navigate(backTarget);
  }

  async function save() {
    if (!form) return;
    setShowErrors(true);
    if (errorCount > 0) return;

    setSaving(true);
    setServerError(null);
    const payload = {
      name: form.name.trim(),
      banner_text: form.banner_text.trim() || null,
      discount_mode: form.discount_mode,
      discount_percent: form.discount_mode === 'percent' ? (form.discount_percent ?? 0) : null,
      tier_prices_inr: form.discount_mode === 'custom_prices' ? cleanTierPrices(form.tier_prices_inr) : {},
      membership_starts_at: form.delay_start ? form.membership_starts_at : null,
      starts_at: istIso(form.start_date, form.start_time || '00:00'),
      ends_at: toIstEndTimestamp(form.end_date, form.end_time || '23:59'),
      is_active: form.is_active,
    };

    try {
      if (mode === 'create') {
        await fetchAdmin('/api/admin/guild-promos', {
          method: 'POST',
          body: JSON.stringify(payload),
        });
        toast.success(`${payload.name} saved — live on the site during its scheduled dates`);
      } else if (promoId) {
        await fetchAdmin(`/api/admin/guild-promos/${promoId}`, {
          method: 'PATCH',
          body: JSON.stringify(payload),
        });
        toast.success(`${payload.name} updated`);
      }
      close();
    } catch (err) {
      setServerError(err instanceof Error ? err.message : 'Something went wrong.');
    } finally {
      setSaving(false);
    }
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

  return (
    <FormDrawer
      open
      size="lg"
      title={mode === 'create' ? 'Create a site-wide sale' : `Edit ${form?.name || 'sale'}`}
      subtitle="Applies automatically on the website, MCP, and Admin — no promo code needed"
      dirty={dirty}
      saving={saving}
      onCancel={close}
      onSave={save}
      errorCount={showErrors ? errorCount : 0}
      errorMessage={serverError}
      saveLabel={mode === 'create' ? 'Save sale' : 'Save changes'}
    >
      {!form || !previewPromo ? (
        <div className="space-y-3">
          <div className="h-24 fr-card animate-pulse" />
          <div className="h-40 fr-card animate-pulse" />
        </div>
      ) : (
        <div className="space-y-6 pb-2">
          {/* NAME & STATUS */}
          <section className="space-y-4">
            <h2 className="fr-lbl">Sale basics</h2>

            {field(
              'name',
              'Sale name',
              <Input
                value={form.name}
                onChange={(e) => set('name', e.target.value)}
                maxLength={60}
                placeholder="e.g. Holiday Sale"
                aria-label="Sale name"
                className="h-11 bg-white"
              />,
              'Shown on the website banner and in Admin reports.',
            )}

            <div className="fr-card px-4 py-3 flex items-center justify-between gap-3">
              <div>
                <Label htmlFor="promo-active" className="cursor-pointer">Sale enabled</Label>
                <p className="text-[13px] text-[#5E574C] mt-0.5">
                  Turns on automatically during the dates below. Switch off to pause immediately.
                </p>
              </div>
              <Switch
                id="promo-active"
                checked={form.is_active}
                onCheckedChange={(on) => set('is_active', on)}
              />
            </div>
          </section>

          {/* DISCOUNT */}
          <section className="space-y-4 pt-5 border-t border-[#E8DECF]">
            <h2 className="fr-lbl">Discount</h2>

            {showErrors && errors.discount && (
              <div className="rounded-xl border border-[#E9B4B4] bg-[#FEF2F2] px-3.5 py-2.5 text-[13px] text-[#991B1B]">
                {errors.discount}
              </div>
            )}

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5" role="radiogroup" aria-label="Discount type">
              <button
                type="button"
                role="radio"
                aria-checked={form.discount_mode === 'percent'}
                onClick={() => set('discount_mode', 'percent')}
                className={`rounded-2xl border p-3.5 text-left transition-colors cursor-pointer ${
                  form.discount_mode === 'percent'
                    ? 'bg-[#FBF7F1] border-[#1A1A1A] ring-1 ring-[#1A1A1A]'
                    : 'bg-white border-[#E5DACB] hover:border-[#CDBFA9]'
                }`}
              >
                <div className="font-semibold text-[15px] text-[#1A1A1A]">% off all plans</div>
                <div className="text-xs text-[#5E574C] mt-0.5">One flat percentage across every plan on sale</div>
              </button>
              <button
                type="button"
                role="radio"
                aria-checked={form.discount_mode === 'custom_prices'}
                onClick={() => set('discount_mode', 'custom_prices')}
                className={`rounded-2xl border p-3.5 text-left transition-colors cursor-pointer ${
                  form.discount_mode === 'custom_prices'
                    ? 'bg-[#FBF7F1] border-[#1A1A1A] ring-1 ring-[#1A1A1A]'
                    : 'bg-white border-[#E5DACB] hover:border-[#CDBFA9]'
                }`}
              >
                <div className="font-semibold text-[15px] text-[#1A1A1A]">Custom sale price per plan</div>
                <div className="text-xs text-[#5E574C] mt-0.5">Set crisp prices like ₹1,999 or leave a plan at regular price</div>
              </button>
            </div>

            {form.discount_mode === 'percent' ? (
              field(
                'discount_percent',
                'Percentage off',
                <div className="space-y-2.5">
                  <div className="flex gap-2 flex-wrap" role="group" aria-label="Quick discount percentages">
                    {PERCENT_CHIPS.map((pct) => {
                      const active = form.discount_percent === pct;
                      return (
                        <button
                          key={pct}
                          type="button"
                          aria-pressed={active}
                          onClick={() => set('discount_percent', pct)}
                          className={`min-h-[38px] px-3.5 rounded-full border text-[14px] font-semibold transition-colors cursor-pointer ${
                            active
                              ? 'bg-[#1A1A1A] text-[#FFF8F0] border-[#1A1A1A]'
                              : 'bg-white text-[#1A1A1A] border-[#CDBFA9] hover:bg-[#FBF7F1]'
                          }`}
                        >
                          {pct === 0 ? 'No discount (0%)' : `${pct}% off`}
                        </button>
                      );
                    })}
                  </div>
                  <NumberInput
                    value={form.discount_percent}
                    onChange={(n) => set('discount_percent', n)}
                    aria-label="Discount percent"
                    className="h-11 bg-white"
                  />
                </div>,
                'Pick 0% if you only want to delay the membership start date without discounting prices.',
              )
            ) : (
              <div className="space-y-3">
                <p className="text-[13px] text-[#5E574C]">
                  Enter the sale price for each plan you want to discount. Leave a plan blank to keep it at its regular price.
                </p>
                {plans.length === 0 ? (
                  <p className="text-sm text-[#5E574C]">No member plans are on sale right now.</p>
                ) : (
                  <div className="space-y-2.5">
                    {plans.map((plan) => {
                      const saleVal = form.tier_prices_inr[plan.tier] ?? null;
                      const err = showErrors ? errors[`tier_${plan.tier}`] : undefined;
                      const savings = saleVal !== null && saleVal < plan.price_inr ? plan.price_inr - saleVal : 0;
                      const pct = savings > 0 && plan.price_inr > 0 ? Math.round((savings / plan.price_inr) * 100) : 0;
                      return (
                        <div key={plan.id} className="fr-card p-3.5 space-y-1.5">
                          <div className="flex items-center justify-between gap-3 flex-wrap">
                            <div className="flex items-center gap-2">
                              <span className="size-3 rounded-full shrink-0" style={{ background: plan.color }} />
                              <span className="font-semibold text-[15px] text-[#1A1A1A]">{TIER_NAMES[plan.tier]}</span>
                              <span className="text-xs text-[#5E574C]">regularly {formatInr(plan.price_inr)}</span>
                            </div>
                            {savings > 0 && (
                              <span className="text-xs font-semibold text-[#1F5048]">
                                Save {formatInr(savings)} ({pct}% off)
                              </span>
                            )}
                          </div>
                          <NumberInput
                            value={saleVal}
                            onChange={(n) => setTierPrice(plan.tier, n)}
                            allowRupees
                            placeholder={`Regular (${formatInr(plan.price_inr)})`}
                            aria-label={`${plan.name} sale price`}
                            className="h-11 bg-white"
                          />
                          {err && <div className="text-[13px] text-[#991B1B]">{err}</div>}
                        </div>
                      );
                    })}
                  </div>
                )}
              </div>
            )}
          </section>

          {/* DELAYED VALIDITY START */}
          <section className="space-y-4 pt-5 border-t border-[#E8DECF]">
            <h2 className="fr-lbl flex items-center gap-1.5">
              <CalendarClock className="h-4 w-4" />
              Membership start date
            </h2>

            <div className="fr-card px-4 py-3 flex items-center justify-between gap-3">
              <div>
                <Label htmlFor="delay-start" className="cursor-pointer">Delay when memberships start</Label>
                <p className="text-[13px] text-[#5E574C] mt-0.5">
                  Great when there are no events left this month — validity starts on the date you pick (e.g. 1 Jan) while buyers can still book upcoming events right away.
                </p>
              </div>
              <Switch
                id="delay-start"
                checked={form.delay_start}
                onCheckedChange={(on) => {
                  set('delay_start', on);
                  if (on && !form.membership_starts_at) set('membership_starts_at', firstOfNextMonthIst());
                }}
              />
            </div>

            {form.delay_start && field(
              'membership_starts_at',
              'Memberships start on (Bangalore date)',
              <Input
                type="date"
                value={form.membership_starts_at}
                onChange={(e) => set('membership_starts_at', e.target.value)}
                aria-label="Memberships start on"
                className="h-11 bg-white"
              />,
              sampleThreeMonthEnd
                ? `Example: a 3-month plan bought during this sale will run ${formatShortIstDate(form.membership_starts_at)} – ${formatShortIstDate(sampleThreeMonthEnd)}.`
                : undefined,
            )}
          </section>

          {/* SCHEDULE (IST) */}
          <section className="space-y-4 pt-5 border-t border-[#E8DECF]">
            <h2 className="fr-lbl">Sale window (Bangalore time)</h2>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              {field(
                'start_date',
                'Starts on',
                <div className="grid grid-cols-[1fr_110px] gap-2">
                  <Input
                    type="date"
                    value={form.start_date}
                    onChange={(e) => set('start_date', e.target.value)}
                    aria-label="Sale start date"
                    className="h-11 bg-white"
                  />
                  <Input
                    type="time"
                    value={form.start_time}
                    onChange={(e) => set('start_time', e.target.value)}
                    aria-label="Sale start time"
                    className="h-11 bg-white"
                  />
                </div>,
              )}

              {field(
                'end_date',
                'Ends on (reverts automatically)',
                <div className="grid grid-cols-[1fr_110px] gap-2">
                  <Input
                    type="date"
                    value={form.end_date}
                    onChange={(e) => set('end_date', e.target.value)}
                    aria-label="Sale end date"
                    className="h-11 bg-white"
                  />
                  <Input
                    type="time"
                    value={form.end_time}
                    onChange={(e) => set('end_time', e.target.value)}
                    aria-label="Sale end time"
                    className="h-11 bg-white"
                  />
                </div>,
                '23:59 runs right through 11:59:59 PM IST.',
              )}
            </div>

            {field(
              'banner_text',
              'Custom banner line (optional)',
              <Input
                value={form.banner_text}
                onChange={(e) => set('banner_text', e.target.value)}
                maxLength={140}
                placeholder={previewBanner || 'Auto-filled from your discount and dates'}
                aria-label="Banner message"
                className="h-11 bg-white"
              />,
              'Leave blank to auto-generate the banner copy from the numbers above.',
            )}
          </section>

          {/* LIVE PREVIEW */}
          <section className="space-y-3 pt-5 border-t border-[#E8DECF]">
            <h2 className="fr-lbl flex items-center gap-1.5">
              <Sparkles className="h-4 w-4" />
              Live preview on the website
            </h2>

            <div className="rounded-xl border-2 border-[#1A1A1A] bg-[#1A1A1A] text-white p-4 shadow-[4px_4px_0_#F47B20] space-y-1.5">
              <div className="flex flex-wrap items-center gap-2">
                <span className="inline-block rounded-full bg-[#FFD166] text-[#1A1A1A] px-2.5 py-0.5 text-[11px] font-bold uppercase tracking-wider">
                  {previewPromo.name}
                </span>
                {form.end_date && (
                  <span className="text-xs text-white/70">
                    Ends {formatShortIstDate(form.end_date)}
                  </span>
                )}
              </div>
              <div className="sg text-[16px] font-bold leading-snug">{previewBanner || 'Add a discount or start date above'}</div>
            </div>

            {plans.length > 0 && (
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                {plans.map((p) => (
                  <GuildPlanCard
                    key={p.id}
                    plan={p}
                    compact
                    promo={promoOverlayForPlan(p, previewPromo)}
                  />
                ))}
              </div>
            )}
          </section>
        </div>
      )}
    </FormDrawer>
  );
}
