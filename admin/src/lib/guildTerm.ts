/**
 * How long a Guild Path membership runs, and when it ends.
 *
 * Since Guild Path v2 a plan's term is part of the plan version the member
 * bought (`plan.term_months`, set on Plans & prices), and the Worker sends each
 * membership with its plan. So the admin tool keeps no table of terms — the
 * old one had already drifted once (Adventurer marked paid here ran six months
 * while the site sold three).
 *
 * The table below is only for a membership that arrives without its plan: it
 * is what the original plans sold.
 */
const ORIGINAL_TERM_MONTHS: Record<string, number> = {
  initiate: 3,
  adventurer: 3,
  guildmaster: 12,
};

/** Fallback for a membership with no plan and an unknown tier: the shortest term sold. */
export const DEFAULT_DURATION_MONTHS = 1;

export function membershipTermMonths(m: {
  tier?: string | null;
  plan?: { term_months: number | null } | null;
} | null | undefined): number {
  const fromPlan = m?.plan?.term_months;
  if (typeof fromPlan === 'number' && fromPlan > 0) return fromPlan;
  return ORIGINAL_TERM_MONTHS[m?.tier ?? ''] ?? DEFAULT_DURATION_MONTHS;
}

/**
 * The expiry for a membership starting on `startsAt` (YYYY-MM-DD) that runs
 * `termMonths` calendar months.
 *
 * Calendar months, clamped to the end of a shorter month — 31 Jan + 1 month is
 * 28/29 Feb, never 3 March — exactly as the Worker's `addMonthsClamped` does
 * on the purchase path, so a membership marked paid here ends on the same day
 * it would have if bought on the site.
 *
 * Returns '' when `startsAt` isn't a real date, so callers can say so rather
 * than throw; date inputs can be cleared.
 */
export function membershipExpiry(startsAt: string, termMonths: number): string {
  const parts = /^(\d{4})-(\d{2})-(\d{2})$/.exec(startsAt);
  if (!parts) return '';
  const [y, m, d] = parts.slice(1).map(Number);
  if (m < 1 || m > 12 || d < 1 || d > 31) return '';
  const targetMonthIndex = (m - 1) + termMonths;
  const ty = y + Math.floor(targetMonthIndex / 12);
  const tm = ((targetMonthIndex % 12) + 12) % 12;
  const lastDay = new Date(Date.UTC(ty, tm + 1, 0)).getUTCDate();
  const day = Math.min(d, lastDay);
  return `${ty}-${String(tm + 1).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
}
