/**
 * Shared INR formatting & validation helpers for the Admin SPA.
 *
 * Whole-rupee values stay compact (`₹500`) while fractional paise values
 * render with two decimals (`₹512.09`) so Razorpay fees, settlements, and
 * Customer Fee Bearer gross collections never lose precision.
 */
export function formatInr(amount: number | null | undefined): string {
  if (amount === null || amount === undefined || !Number.isFinite(amount)) return '—';
  const roundedPaise = Math.round(amount * 100);
  const absRupees = Math.abs(roundedPaise) / 100;
  const hasPaise = Math.abs(roundedPaise) % 100 !== 0;
  const formatted = absRupees.toLocaleString('en-IN', {
    minimumFractionDigits: hasPaise ? 2 : 0,
    maximumFractionDigits: 2,
  });
  return roundedPaise < 0 ? `−₹${formatted}` : `₹${formatted}`;
}

export const formatINR = formatInr;

export function formatPaise(paise: number | null | undefined): string {
  if (paise === null || paise === undefined || !Number.isFinite(paise)) return '—';
  return formatInr(paise / 100);
}

/** True when `n` is a positive finite rupee amount with at most two decimal places. */
export function isValidDecimalRupee(n: number | null | undefined): boolean {
  if (typeof n !== 'number' || !Number.isFinite(n) || n <= 0) return false;
  return Math.abs(Math.round(n * 100) - n * 100) < 1e-6;
}
