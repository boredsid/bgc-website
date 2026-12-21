import {
  formatInr,
  periodLabel,
  planBenefitLines,
  type GuildPlan,
  type PromoCardOverlay,
} from '@/lib/guildPlan';

/**
 * A plan card as the Guild Path page shows it, for previews in the admin
 * tool. The bullets come from the same generator as the site's (copied from
 * the Worker), so what you see here is what members see.
 */
export function GuildPlanCard({
  plan,
  compact = false,
  promo,
}: {
  plan: GuildPlan;
  compact?: boolean;
  promo?: PromoCardOverlay | null;
}) {
  const lines = planBenefitLines(plan, { deferredStartLabel: promo?.deferredStartLabel ?? null });
  const displayPrice = promo ? promo.price_inr : plan.price_inr;
  return (
    <div
      className="relative overflow-hidden rounded-xl border-2 border-[#1A1A1A] shadow-[4px_4px_0_#1A1A1A] text-[#1A1A1A]"
      style={{ background: plan.color }}
      aria-label={`${plan.name} card preview`}
    >
      {/* Same as the site: the badge is a band across the top of the card. */}
      {plan.badge && (
        <div className="px-4 py-2 text-center text-xs font-bold uppercase tracking-[0.18em] bg-[#1A1A1A] text-white">
          {plan.badge}
        </div>
      )}
      <div className="p-4">
        <div className="flex flex-wrap items-center justify-between gap-2 mb-2">
          <span className="inline-block rounded-full bg-[#1A1A1A] text-white px-2.5 py-0.5 text-xs font-semibold">
            {plan.name}
          </span>
          {promo?.discount_label && (
            <span className="inline-block rounded-full bg-[#1A1A1A] text-[#FFD166] px-2.5 py-0.5 text-[11px] font-bold uppercase tracking-wider">
              {promo.discount_label}
            </span>
          )}
        </div>
        <div className="flex flex-wrap items-baseline gap-x-1.5 mb-2">
          {promo?.original_price_inr !== null && promo?.original_price_inr !== undefined && (
            <span className="text-base font-semibold line-through opacity-55">
              {formatInr(promo.original_price_inr)}
            </span>
          )}
          <span className={compact ? 'text-2xl font-bold' : 'text-3xl font-bold'}>
            {plan.kind === 'community_host' ? 'Free' : formatInr(displayPrice)}
          </span>
          <span className="text-sm opacity-70">/ {periodLabel(plan.term_months)}</span>
        </div>
        <ul className="space-y-1 text-sm list-none p-0 m-0">
          {lines.map((line, i) => (
            <li key={i} className="flex gap-2"><span aria-hidden="true">✓</span><span>{line}</span></li>
          ))}
        </ul>
      </div>
    </div>
  );
}
