import { toast } from 'sonner';

/** Format a 10-digit Indian phone number as `98450 31207`. */
export function formatPhoneDisplay(phone: string | null | undefined): string {
  if (!phone) return '—';
  const digits = phone.replace(/\D/g, '');
  const ten = digits.length === 12 && digits.startsWith('91') ? digits.slice(2) : digits;
  if (ten.length === 10) return `${ten.slice(0, 5)} ${ten.slice(5)}`;
  return phone;
}

/** Normalize to digits with Indian 91 prefix for wa.me links. */
export function toWaDigits(phone: string): string {
  const digits = phone.replace(/\D/g, '');
  if (digits.length === 10) return `91${digits}`;
  return digits;
}

/** Build a direct https://wa.me/... link for one person with an optional pre-filled message. */
export function whatsappDirectUrl(phone: string, message?: string): string {
  const digits = toWaDigits(phone);
  if (!message) return `https://wa.me/${digits}`;
  return `https://wa.me/${digits}?text=${encodeURIComponent(message)}`;
}

/** Build a tel: link for direct calling. */
export function telHref(phone: string): string {
  const digits = phone.replace(/\D/g, '');
  if (digits.length === 10) return `tel:+91${digits}`;
  if (digits.length === 12 && digits.startsWith('91')) return `tel:+${digits}`;
  return `tel:${phone}`;
}

/**
 * Copy a comma-separated list of phone numbers plus a pre-filled WhatsApp
 * message to the clipboard (matches BGC's existing WhatsApp broadcast workflow).
 */
export async function copyWhatsAppBroadcast(
  phones: string[],
  message: string,
  successLabel?: string,
): Promise<boolean> {
  const clean = [...new Set(phones.map((p) => p.trim()).filter(Boolean))];
  if (clean.length === 0) {
    toast.error('No phone numbers to copy.');
    return false;
  }
  const payload = `${clean.join(', ')}\n\n${message}`;
  try {
    await navigator.clipboard.writeText(payload);
    toast.success(
      successLabel ?? `Copied ${clean.length} ${clean.length === 1 ? 'number' : 'numbers'} + message to clipboard`,
    );
    return true;
  } catch {
    toast.error('Could not copy to clipboard');
    return false;
  }
}
