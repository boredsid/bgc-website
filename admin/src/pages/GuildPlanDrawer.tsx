import { useEffect, useMemo, useState } from 'react';
import { useNavigate, useParams } from 'react-router-dom';
import { AlertCircle, Minus, Plus } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Switch } from '@/components/ui/switch';
import { Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { FormDrawer } from '@/components/FormDrawer';
import { NumberInput } from '@/components/NumberInput';
import { GuildPlanCard } from '@/components/GuildPlanCard';
import { fetchAdmin, showApiError } from '@/lib/api';
import { PLAN_COLORS, formatInr, planBenefitLines, type AdminGuildPlan, type GuildPlan } from '@/lib/guildPlan';
import { toast } from 'sonner';

/** The numbers and display an admin may change. Name, family and the tag-along rule stay put. */
interface PlanForm {
  price_inr: number | null;
  term_months: number | null;
  event_discount_percent: number | null;
  tag_along_seats: number;
  replay_discount_percent: number | null;
  replay_discount_max_inr: number | null;
  seat_discount_cap_inr: number | null;
  badge: string;
  color: string;
  extra_benefit: string;
}

const TERMS: (keyof PlanForm)[] = [
  'price_inr', 'term_months', 'event_discount_percent', 'tag_along_seats',
  'replay_discount_percent', 'replay_discount_max_inr', 'seat_discount_cap_inr',
];

function formOf(plan: GuildPlan): PlanForm {
  return {
    price_inr: plan.price_inr,
    term_months: plan.term_months,
    event_discount_percent: plan.event_discount_percent,
    tag_along_seats: plan.tag_along_seats,
    replay_discount_percent: plan.replay_discount_percent,
    replay_discount_max_inr: plan.replay_discount_max_inr,
    seat_discount_cap_inr: plan.seat_discount_cap_inr,
    badge: plan.badge ?? '',
    color: plan.color,
    extra_benefit: plan.extra_benefit ?? '',
  };
}

const whole = (n: number | null, min: number, max: number) =>
  n !== null && Number.isInteger(n) && n >= min && n <= max;

/** The same checks the Worker makes, worded as fixes. */
export function planFormErrors(f: PlanForm): Partial<Record<keyof PlanForm, string>> {
  const e: Partial<Record<keyof PlanForm, string>> = {};
  if (!whole(f.price_inr, 0, 100000)) e.price_inr = 'Enter a price in whole rupees, up to ₹1,00,000.';
  if (!whole(f.term_months, 1, 24)) e.term_months = 'A plan has to last between 1 and 24 months.';
  if (!whole(f.event_discount_percent, 0, 100)) e.event_discount_percent = 'Pick a discount from 0% to 100%.';
  if (!whole(f.tag_along_seats, 0, 20)) e.tag_along_seats = 'Free tag-along seats go from 0 to 20.';
  if (!whole(f.replay_discount_percent, 0, 100)) e.replay_discount_percent = 'Pick a REPLAY discount from 0% to 100%.';
  if (f.replay_discount_max_inr !== null && !whole(f.replay_discount_max_inr, 0, 100000)) {
    e.replay_discount_max_inr = 'Enter whole rupees, or switch the limit off.';
  }
  if (f.seat_discount_cap_inr !== null && !whole(f.seat_discount_cap_inr, 0, 100000)) {
    e.seat_discount_cap_inr = 'Enter whole rupees per ticket, or switch on "No limit".';
  }
  if (f.badge.trim().length > 20) e.badge = 'Keep the badge to 20 characters, like "Recommended".';
  if (f.extra_benefit.trim().length > 80) e.extra_benefit = 'Keep the extra line to 80 characters.';
  return e;
}

/** Soft warnings: allowed, but worth a second look. */
export function planFormWarnings(f: PlanForm): string[] {
  const w: string[] = [];
  if ((f.price_inr ?? 0) > 20000) w.push("That price is well above any plan so far — did you add an extra zero?");
  if (f.event_discount_percent === 100 && f.seat_discount_cap_inr === null) {
    w.push('With no limit, a ₹3,000 event would be completely free. Most plans cover up to ₹1,000.');
  }
  return w;
}

function Chips<T extends number>({ value, options, onPick, suffix, label }: {
  value: T | null; options: T[]; onPick: (v: T) => void; suffix: string; label: string;
}) {
  return (
    <div className="flex gap-2 flex-wrap" role="group" aria-label={label}>
      {options.map((o) => {
        const active = value === o;
        return (
          <button
            key={o}
            type="button"
            aria-pressed={active}
            onClick={() => onPick(o)}
            className={`min-h-[38px] px-3.5 rounded-full border text-[14px] font-semibold transition-colors cursor-pointer ${
              active
                ? 'bg-[#1A1A1A] text-[#FFF8F0] border-[#1A1A1A]'
                : 'bg-white text-[#1A1A1A] border-[#CDBFA9] hover:bg-[#FBF7F1]'
            }`}
          >
            {o === 0 && suffix === '%' ? 'None' : `${o}${suffix}`}
          </button>
        );
      })}
    </div>
  );
}

export default function GuildPlanDrawer() {
  const navigate = useNavigate();
  const { planId } = useParams();
  const [plan, setPlan] = useState<AdminGuildPlan | null>(null);
  const [form, setForm] = useState<PlanForm | null>(null);
  const [saving, setSaving] = useState(false);
  const [showErrors, setShowErrors] = useState(false);
  const [serverError, setServerError] = useState<string | null>(null);
  const [askVersion, setAskVersion] = useState(false);

  useEffect(() => {
    fetchAdmin<{ plans: AdminGuildPlan[] }>('/api/admin/guild-plans')
      .then((r) => {
        const found = r.plans.find((p) => p.id === planId) ?? null;
        if (!found || found.kind !== 'member') {
          toast.error("That plan can't be edited here.");
          navigate('/money/plans');
          return;
        }
        setPlan(found);
        setForm(formOf(found));
      })
      .catch(showApiError);
  }, [planId, navigate]);

  const initial = useMemo(() => (plan ? formOf(plan) : null), [plan]);
  const dirty = !!form && !!initial && JSON.stringify(form) !== JSON.stringify(initial);
  const termsChanged = !!form && !!initial && TERMS.some((k) => form[k] !== initial[k]);
  const makesNewVersion = !!plan?.sold && termsChanged;
  const errors = form ? planFormErrors(form) : {};
  const errorCount = Object.keys(errors).length;
  const warnings = form ? planFormWarnings(form) : [];

  const preview: GuildPlan | null = plan && form ? {
    ...plan,
    price_inr: form.price_inr ?? 0,
    term_months: form.term_months ?? 1,
    event_discount_percent: form.event_discount_percent ?? 0,
    tag_along_seats: form.tag_along_seats,
    replay_discount_percent: form.replay_discount_percent ?? 0,
    replay_discount_max_inr: form.replay_discount_max_inr,
    seat_discount_cap_inr: form.seat_discount_cap_inr,
    badge: form.badge.trim() || null,
    color: form.color,
    extra_benefit: form.extra_benefit.trim() || null,
  } : null;

  function set<K extends keyof PlanForm>(k: K, v: PlanForm[K]) {
    setForm((f) => (f ? { ...f, [k]: v } : f));
  }

  function close() { navigate('..', { relative: 'path' }); }

  function attemptSave() {
    setShowErrors(true);
    if (errorCount > 0 || !form || !plan) return;
    if (makesNewVersion) setAskVersion(true);
    else void save(false);
  }

  async function save(putOnSale: boolean) {
    if (!form || !plan || !initial) return;
    setSaving(true);
    setServerError(null);
    const changed: Record<string, unknown> = {};
    for (const k of Object.keys(form) as (keyof PlanForm)[]) {
      if (form[k] !== initial[k]) changed[k] = typeof form[k] === 'string' ? (form[k] as string).trim() || null : form[k];
    }
    try {
      const r = await fetchAdmin<{ plan: AdminGuildPlan; created_new_version: boolean }>(
        `/api/admin/guild-plans/${plan.id}`,
        { method: 'PATCH', body: JSON.stringify({ ...changed, put_on_sale: putOnSale }) },
      );
      if (r.created_new_version) {
        toast.success(putOnSale
          ? `New ${plan.name} version is on sale — live on the site within a minute`
          : `Saved as a new ${plan.name} draft`);
      } else {
        toast.success(r.plan.on_sale ? 'Saved — live on the site within a minute' : 'Saved');
      }
      setAskVersion(false);
      close();
    } catch (err) {
      setAskVersion(false);
      setServerError(err instanceof Error ? err.message : 'Something went wrong.');
    } finally {
      setSaving(false);
    }
  }

  function field(key: keyof PlanForm, label: string, control: React.ReactNode, hint?: string) {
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
    <>
      <FormDrawer
        open
        size="lg"
        title={plan ? `Edit ${plan.name}` : 'Edit plan'}
        subtitle={plan ? `v${plan.version} · ${plan.on_sale ? 'on sale' : 'not on sale'}${plan.active_members > 0 ? ` · ${plan.active_members} hold it` : ''}` : undefined}
        dirty={dirty}
        saving={saving}
        onCancel={close}
        onSave={attemptSave}
        errorCount={showErrors ? errorCount : 0}
        errorMessage={serverError}
        saveLabel={makesNewVersion ? 'Save as new version' : 'Save'}
      >
        {!plan || !form || !preview ? (
          <div className="space-y-3">
            <div className="h-40 fr-card animate-pulse" />
            <div className="h-11 rounded-xl bg-[#EDE3D3] animate-pulse" />
          </div>
        ) : (
          <div className="space-y-6 pb-2">
            {plan.sold && (
              <div className="fr-card-needs p-3.5 flex items-start gap-2.5 text-[14px] text-[#1A1A1A] leading-snug">
                <AlertCircle className="h-4 w-4 text-[#9A3F05] shrink-0 mt-0.5" />
                <span>
                  {plan.active_members > 0
                    ? `${plan.active_members} ${plan.active_members === 1 ? 'person holds' : 'people hold'} this version. `
                    : 'Someone has bought this version. '}
                  Changing price, length, or benefits makes <strong>version {plan.version + 1}</strong>; existing members keep what they bought.
                </span>
              </div>
            )}

            {warnings.map((w) => (
              <div key={w} className="fr-card-needs px-3.5 py-2.5 text-[13px] text-[#7A3806]">
                {w}
              </div>
            ))}

            {/* PRICING & TERM */}
            <section className="space-y-4">
              <h2 className="fr-lbl">Price &amp; length</h2>
              {field('price_inr', 'Price', (
                <NumberInput
                  value={form.price_inr}
                  onChange={(n) => set('price_inr', n)}
                  allowRupees
                  aria-label="Price"
                  className="h-11"
                />
              ))}

              {field('term_months', 'Lasts', (
                <div className="space-y-2">
                  <Chips label="Lasts" value={form.term_months} options={[1, 2, 3, 6, 12]} suffix=" mo" onPick={(v) => set('term_months', v)} />
                  {![1, 2, 3, 6, 12].includes(form.term_months ?? -1) && (
                    <NumberInput value={form.term_months} onChange={(n) => set('term_months', n)} aria-label="Months" className="h-11" />
                  )}
                </div>
              ), 'Months from the day it starts.')}
            </section>

            {/* BENEFITS */}
            <section className="space-y-4 pt-5 border-t border-[#E8DECF]">
              <h2 className="fr-lbl">Benefits</h2>

              {field('event_discount_percent', 'Discount on their own seat at every event', (
                <div className="space-y-2">
                  <Chips label="Event discount" value={form.event_discount_percent} options={[100, 50, 25, 20]} suffix="%" onPick={(v) => set('event_discount_percent', v)} />
                  <NumberInput value={form.event_discount_percent} onChange={(n) => set('event_discount_percent', n)} aria-label="Event discount percent" />
                </div>
              ), 'Excludes REPLAY. Once per event.')}

              {field('seat_discount_cap_inr', 'Covers up to, per event ticket', (
                <div className="space-y-2.5">
                  <div className="fr-card px-4 py-3 flex items-center justify-between gap-3">
                    <div>
                      <Label htmlFor="no-cap" className="cursor-pointer">No limit</Label>
                      <p className="text-[13px] text-[#5E574C] mt-0.5">
                        Covers the full ticket price, even for high-priced events
                      </p>
                    </div>
                    <Switch
                      id="no-cap"
                      checked={form.seat_discount_cap_inr === null}
                      onCheckedChange={(none) => set('seat_discount_cap_inr', none ? null : 1000)}
                    />
                  </div>
                  {form.seat_discount_cap_inr !== null && (
                    <NumberInput value={form.seat_discount_cap_inr} onChange={(n) => set('seat_discount_cap_inr', n)} allowRupees aria-label="Covers up to" />
                  )}
                </div>
              ), 'Cover charges included. Above this, the member pays the difference.')}

              {plan.tag_along_kind === 'allowance' && field('tag_along_seats', 'Free tag-along seats', (
                <div className="inline-flex items-center rounded-[10px] border border-[#CDBFA9] bg-white overflow-hidden">
                  <button
                    type="button"
                    aria-label="One fewer tag-along"
                    onClick={() => set('tag_along_seats', Math.max(0, form.tag_along_seats - 1))}
                    className="size-11 flex items-center justify-center text-[#1A1A1A] hover:bg-[#F5EFE5] transition-colors cursor-pointer"
                  >
                    <Minus className="h-4 w-4" />
                  </button>
                  <span className="sg w-12 text-center text-[18px] font-bold text-[#1A1A1A] tabular-nums" aria-live="polite">
                    {form.tag_along_seats}
                  </span>
                  <button
                    type="button"
                    aria-label="One more tag-along"
                    onClick={() => set('tag_along_seats', Math.min(20, form.tag_along_seats + 1))}
                    className="size-11 flex items-center justify-center text-[#1A1A1A] hover:bg-[#F5EFE5] transition-colors cursor-pointer"
                  >
                    <Plus className="h-4 w-4" />
                  </button>
                </div>
              ), 'Friends who come free over the whole membership, at one event or spread out.')}

              {field('replay_discount_percent', 'REPLAY pass discount', (
                <div className="space-y-2.5">
                  <Chips label="REPLAY discount" value={form.replay_discount_percent} options={[0, 25, 50, 100]} suffix="%" onPick={(v) => set('replay_discount_percent', v)} />
                  <NumberInput value={form.replay_discount_percent} onChange={(n) => set('replay_discount_percent', n)} aria-label="REPLAY discount percent" />
                  <div className="fr-card px-4 py-3 flex items-center justify-between gap-3">
                    <Label htmlFor="replay-max" className="cursor-pointer">Limit it to a rupee amount</Label>
                    <Switch
                      id="replay-max"
                      checked={form.replay_discount_max_inr !== null}
                      onCheckedChange={(on) => set('replay_discount_max_inr', on ? 1000 : null)}
                    />
                  </div>
                  {form.replay_discount_max_inr !== null && (
                    <NumberInput value={form.replay_discount_max_inr} onChange={(n) => set('replay_discount_max_inr', n)} allowRupees aria-label="REPLAY discount limit" />
                  )}
                </div>
              ), "Off the member's first REPLAY ticket, bought on replaycon.in.")}
            </section>

            {/* CARD DISPLAY */}
            <section className="space-y-4 pt-5 border-t border-[#E8DECF]">
              <h2 className="fr-lbl">Card display</h2>

              {field('badge', 'Badge (optional)', (
                <div className="space-y-2">
                  <Input value={form.badge} onChange={(e) => set('badge', e.target.value)} maxLength={20} aria-label="Badge" placeholder="e.g. Recommended" />
                  <div className="flex gap-2 flex-wrap">
                    {['Recommended', 'Best Value', 'New'].map((b) => (
                      <button
                        key={b}
                        type="button"
                        onClick={() => set('badge', b)}
                        className={`min-h-[34px] px-3 rounded-full border text-[13px] font-semibold transition-colors cursor-pointer ${
                          form.badge === b
                            ? 'bg-[#1A1A1A] text-[#FFF8F0] border-[#1A1A1A]'
                            : 'bg-white text-[#1A1A1A] border-[#CDBFA9] hover:bg-[#FBF7F1]'
                        }`}
                      >
                        {b}
                      </button>
                    ))}
                    {form.badge && (
                      <button
                        type="button"
                        onClick={() => set('badge', '')}
                        className="min-h-[34px] px-3 rounded-full text-[13px] font-semibold text-[#5E574C] hover:text-[#1A1A1A] cursor-pointer"
                      >
                        No badge
                      </button>
                    )}
                  </div>
                </div>
              ))}

              {field('color', 'Card colour', (
                <div className="flex gap-2.5 flex-wrap pt-0.5" role="radiogroup" aria-label="Card colour">
                  {PLAN_COLORS.map((c) => {
                    const selected = form.color === c.value;
                    return (
                      <button
                        key={c.value}
                        type="button"
                        role="radio"
                        aria-checked={selected}
                        aria-label={c.name}
                        title={c.name}
                        onClick={() => set('color', c.value)}
                        className={`size-9 rounded-full cursor-pointer transition-shadow ${
                          selected
                            ? 'ring-2 ring-[#1A1A1A] ring-offset-2 ring-offset-[#FFF8F0]'
                            : 'border border-black/15'
                        }`}
                        style={{ background: c.value }}
                      />
                    );
                  })}
                </div>
              ))}

              {field('extra_benefit', 'Extra benefit line (optional)', (
                <Input
                  value={form.extra_benefit}
                  onChange={(e) => set('extra_benefit', e.target.value)}
                  maxLength={80}
                  aria-label="Extra benefit line"
                  placeholder="Shown as one more bullet on the card"
                />
              ))}
            </section>

            {/* LIVE PREVIEW */}
            <section className="space-y-3 pt-5 border-t border-[#E8DECF]">
              <h2 className="fr-lbl">Live preview on the website</h2>
              <GuildPlanCard plan={preview} />
              <div className="fr-card p-3.5 space-y-1">
                <div className="fr-lbl">The website will say</div>
                <p className="text-[14px] text-[#3B362F] leading-relaxed">
                  {planBenefitLines(preview).join(' · ')}
                </p>
              </div>
            </section>
          </div>
        )}
      </FormDrawer>

      <Dialog open={askVersion} onOpenChange={(o) => { if (!o && !saving) setAskVersion(false); }}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Save as a new version of {plan?.name}?</DialogTitle>
          </DialogHeader>
          {plan && preview && (
            <div className="text-[14px] text-[#3B362F] space-y-2.5 leading-relaxed">
              <p>
                {plan.active_members > 0
                  ? `${plan.active_members} ${plan.active_members === 1 ? 'person holds' : 'people hold'} ${plan.name} at ${formatInr(plan.price_inr)}. They keep those terms until their membership ends.`
                  : 'Someone has already bought this version, so it stays as it is.'}
              </p>
              <div className="fr-card p-3.5 space-y-1.5">
                <p className="font-semibold text-[#1A1A1A]">New buyers would pay {formatInr(preview.price_inr)} for:</p>
                <ul className="list-disc pl-5 space-y-0.5 text-[#3B362F]">
                  {planBenefitLines(preview).map((line, i) => <li key={i}>{line}</li>)}
                </ul>
              </div>
            </div>
          )}
          <DialogFooter className="gap-2">
            <Button variant="outline" onClick={() => save(false)} disabled={saving}>Save as draft</Button>
            <Button onClick={() => save(true)} disabled={saving}>{saving ? 'Saving…' : 'Save and put on sale'}</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  );
}
