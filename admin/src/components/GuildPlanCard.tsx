import { formatInr, periodLabel, planBenefitLines, type GuildPlan } from '@/lib/guildPlan';

/**
 * A plan card as the Guild Path page shows it, for previews in the admin
 * tool. The bullets come from the same generator as the site's (copied from
 * the Worker), so what you see here is what members see.
 */
export function GuildPlanCard({ plan, compact = false }: { plan: GuildPlan; compact?: boolean }) {
  const lines = planBenefitLines(plan);
  return (
    <div
      className="relative rounded-xl border-2 border-foreground p-4 shadow-[4px_4px_0_hsl(var(--foreground))] text-[#1A1A1A]"
      style={{ background: plan.color }}
      aria-label={`${plan.name} card preview`}
    >
      {plan.badge && (
        <span className="absolute top-3 right-3 rounded-full bg-[#1A1A1A] text-white px-2 py-0.5 text-[11px] font-semibold">
          {plan.badge}
        </span>
      )}
      <span className="inline-block rounded-full bg-[#1A1A1A] text-white px-2.5 py-0.5 text-xs font-semibold mb-2">
        {plan.name}
      </span>
      <div className="flex flex-wrap items-baseline gap-x-1 mb-2">
        <span className={compact ? 'text-2xl font-bold' : 'text-3xl font-bold'}>
          {plan.kind === 'community_host' ? 'Free' : formatInr(plan.price_inr)}
        </span>
        <span className="text-sm opacity-70">/ {periodLabel(plan.term_months)}</span>
      </div>
      <ul className="space-y-1 text-sm list-none p-0 m-0">
        {lines.map((line, i) => (
          <li key={i} className="flex gap-2"><span aria-hidden="true">✓</span><span>{line}</span></li>
        ))}
      </ul>
    </div>
  );
}
