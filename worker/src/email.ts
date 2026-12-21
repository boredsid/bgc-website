import type { SupabaseClient } from '@supabase/supabase-js';
import type { Env } from './index';
import {
  renderAdminPaymentAlertEmail,
  renderBookingSeatsCancelledEmail,
  renderDdSubmissionEmail,
  renderEventRegistrationEmail,
  renderGuildPurchaseEmail,
  renderManualPaymentReceiptEmail,
  renderRefundEmail,
  renderWaitlistEmail,
  type AdminPaymentAlertPayload,
  type BookingSeatsCancelledEmailPayload,
  type DdSubmissionEmailPayload,
  type EventEmailPayload,
  type GuildPurchaseEmailPayload,
  type ManualPaymentReceiptPayload,
  type RefundEmailPayload,
  type RenderedEmail,
  type WaitlistEmailPayload,
} from './email-templates';
import { redactEmails, sendViaResend } from './resend';

export interface EmailDeliveryResult {
  ok: boolean;
  provider?: 'resend' | 'apps_script';
  error?: string;
}

export type {
  AdminPaymentAlertPayload,
  BookingSeatsCancelledEmailPayload,
  DdSubmissionEmailPayload,
  EventEmailPayload,
  GuildPurchaseEmailPayload,
  ManualPaymentReceiptPayload,
  RefundEmailPayload,
  WaitlistEmailPayload,
} from './email-templates';

// Which service sends email is chosen by the EMAIL_PROVIDER secret, so it can
// be switched (and switched back) without a code deploy:
//   - "resend": the worker renders the email and sends it through Resend. If
//     Resend fails and the Apps Script is still configured, the same payload
//     goes to the Apps Script instead, so a Resend problem never loses an email.
//   - anything else, or unset: the Google Apps Script webhook renders and
//     sends it, exactly as before Resend existed.

type EmailType =
  | 'event_registration'
  | 'guild_purchase'
  | 'event_waitlist'
  | 'dd_submission'
  | 'payment_refund'
  | 'booking_seats_cancelled'
  | 'manual_payment_receipt'
  | 'admin_payment_alert';

// When the Apps Script is the fallback it runs after up to 15.5s of Resend
// attempts, inside a waitUntil that ends 30s after the response, so it gets a
// deadline of its own. As the primary sender it keeps no timeout, as before.
export const FALLBACK_TIMEOUT_MS = 12_000;

// The Resend API key, trimmed (a pasted secret can carry a newline, which
// would make every request's Authorization header invalid), or null when
// Resend isn't the chosen sender.
function resendKey(env: Env): string | null {
  const provider = (env.EMAIL_PROVIDER ?? '').trim().toLowerCase();
  if (provider !== 'resend') {
    if (provider && provider !== 'apps_script') {
      console.error(`[email] unknown EMAIL_PROVIDER "${provider}"; using the apps script`);
    }
    return null;
  }
  const key = (env.RESEND_API_KEY ?? '').trim();
  if (!key) {
    console.error('[email] EMAIL_PROVIDER is resend but RESEND_API_KEY is not set; using the apps script');
    return null;
  }
  return key;
}

function appsScriptConfigured(env: Env): boolean {
  return Boolean(env.APPS_SCRIPT_URL && env.APPS_SCRIPT_SECRET);
}

async function deliver(
  type: EmailType,
  payload: object,
  render: () => RenderedEmail,
  env: Env,
): Promise<EmailDeliveryResult> {
  const apiKey = resendKey(env);
  if (!apiKey) {
    const res = await postToAppsScript({ type, ...payload }, env);
    return res.ok ? { ok: true, provider: 'apps_script' } : { ok: false, error: res.error };
  }

  let ambiguous = false;
  let rendered: RenderedEmail | null = null;
  let primaryError: string | undefined;
  try {
    rendered = render();
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    primaryError = `Could not render email: ${msg}`;
    console.error(`[email] could not render ${type}: ${msg}`);
  }
  if (rendered) {
    const result = await sendViaResend(apiKey, rendered, type);
    if (result.ok) {
      console.log(`[email] sent via resend type=${type} id=${result.id ?? 'unknown'}`);
      return { ok: true, provider: 'resend' };
    }
    ambiguous = Boolean(result.ambiguous);
    primaryError = result.error || (result.status ? `Resend HTTP ${result.status}` : 'Resend request failed');
    console.error(`[email] resend failed type=${type} status=${result.status ?? 'no response'} ${result.error ?? ''}`.trim());
  }

  if (!appsScriptConfigured(env)) {
    console.error(`[email] no apps script fallback configured; email not sent type=${type}`);
    return { ok: false, error: primaryError || 'Email delivery failed' };
  }
  // When Resend may already have accepted the email, sending it again risks a
  // duplicate; a duplicate is better than a customer getting nothing.
  console.error(
    ambiguous
      ? `[email] resend outcome unknown; falling back to apps script (possible duplicate) type=${type}`
      : `[email] falling back to apps script type=${type}`,
  );
  try {
    const sent = await postToAppsScript({ type, ...payload }, env, FALLBACK_TIMEOUT_MS);
    if (sent.ok) {
      console.log(`[email] sent via apps script fallback type=${type}`);
      return { ok: true, provider: 'apps_script' };
    }
    console.error(`[email] email not sent type=${type}: apps script fallback refused it`);
    return { ok: false, error: sent.error || primaryError || 'Email delivery failed' };
  } catch (err) {
    const reason = err instanceof Error ? `${err.name}: ${err.message}` : String(err);
    const redacted = redactEmails(reason);
    console.error(`[email] email not sent type=${type}: apps script fallback failed: ${redacted}`);
    return { ok: false, error: redacted };
  }
}

// Returns whether the script reported success. Without a timeout it behaves
// exactly as it did before Resend existed (a network error throws to the
// caller's .catch).
async function postToAppsScript(
  body: Record<string, unknown>,
  env: Env,
  timeoutMs?: number,
): Promise<{ ok: boolean; error?: string }> {
  if (!env.APPS_SCRIPT_URL || !env.APPS_SCRIPT_SECRET) {
    console.error('[email] APPS_SCRIPT_URL or APPS_SCRIPT_SECRET not configured; skipping');
    return { ok: false, error: 'Email service not configured' };
  }

  const controller = timeoutMs === undefined ? null : new AbortController();
  const timer = controller ? setTimeout(() => controller.abort(), timeoutMs) : null;
  try {
    const res = await fetch(env.APPS_SCRIPT_URL, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ ...body, secret: env.APPS_SCRIPT_SECRET }),
      redirect: 'follow',
      ...(controller ? { signal: controller.signal } : {}),
    });

    if (!res.ok) {
      const text = await res.text().catch(() => '<unreadable>');
      const redacted = redactEmails(text);
      console.error(`[email] non-OK response: ${res.status} ${redacted}`);
      return { ok: false, error: `HTTP ${res.status}: ${redacted}`.trim() };
    }

    // The script's errors (e.g. MailApp rejecting an address) can quote the
    // recipient, and these logs are kept.
    const result = await res.json<{ success?: boolean; error?: string }>().catch(() => null);
    if (!result?.success) {
      console.error(`[email] non-success body: ${redactEmails(JSON.stringify(result))}`);
      return {
        ok: false,
        error: result?.error ? redactEmails(result.error) : 'Email service rejected the request',
      };
    }
    return { ok: true };
  } finally {
    if (timer) clearTimeout(timer);
  }
}

export async function sendEventRegistrationEmail(
  payload: EventEmailPayload,
  env: Env
): Promise<void> {
  await deliver('event_registration', payload, () => renderEventRegistrationEmail(payload), env);
}

/**
 * Sends a registration confirmation email and records the outcome
 * (`sent` / `failed`, timestamp, and redacted error) on the registration row.
 * Never throws so it is safe inside `ctx.waitUntil`.
 */
export async function sendEventRegistrationEmailTracked(
  supabase: SupabaseClient,
  registrationId: string,
  payload: EventEmailPayload,
  env: Env,
): Promise<EmailDeliveryResult> {
  let result: EmailDeliveryResult;
  try {
    result = await deliver('event_registration', payload, () => renderEventRegistrationEmail(payload), env);
  } catch (err) {
    console.error('[email] send error', err);
    const reason = err instanceof Error ? `${err.name}: ${err.message}` : String(err);
    result = { ok: false, error: redactEmails(reason) };
  }

  const update = result.ok
    ? { email_status: 'sent', email_sent_at: new Date().toISOString(), email_error: null }
    : { email_status: 'failed', email_error: redactEmails(result.error || 'Email delivery failed') };

  try {
    const { error } = await supabase
      .from('registrations')
      .update(update)
      .eq('id', registrationId);
    if (error) {
      console.error('[email] failed to update registration email status', error);
    }
  } catch (err) {
    console.error('[email] failed to update registration email status', err);
  }

  return result;
}

export async function sendGuildPurchaseEmail(
  payload: GuildPurchaseEmailPayload,
  env: Env
): Promise<void> {
  await deliver('guild_purchase', payload, () => renderGuildPurchaseEmail(payload), env);
}

export async function sendGuildPurchaseEmailTracked(
  supabase: SupabaseClient,
  guildMemberId: string,
  payload: GuildPurchaseEmailPayload,
  env: Env,
): Promise<EmailDeliveryResult> {
  let result: EmailDeliveryResult;
  try {
    result = await deliver('guild_purchase', payload, () => renderGuildPurchaseEmail(payload), env);
  } catch (err) {
    console.error('[email] guild send error', err);
    const reason = err instanceof Error ? `${err.name}: ${err.message}` : String(err);
    result = { ok: false, error: redactEmails(reason) };
  }

  const update = result.ok
    ? { email_status: 'sent', email_sent_at: new Date().toISOString(), email_error: null }
    : { email_status: 'failed', email_error: redactEmails(result.error || 'Email delivery failed') };

  try {
    const { error } = await supabase
      .from('guild_path_members')
      .update(update)
      .eq('id', guildMemberId);
    if (error) {
      console.error('[email] failed to update guild email status', error);
    }
  } catch (err) {
    console.error('[email] failed to update guild email status', err);
  }

  return result;
}

export async function sendRefundEmail(
  payload: RefundEmailPayload,
  env: Env,
): Promise<void> {
  await deliver('payment_refund', payload, () => renderRefundEmail(payload), env);
}

export async function sendBookingSeatsCancelledEmail(
  payload: BookingSeatsCancelledEmailPayload,
  env: Env,
): Promise<void> {
  await deliver('booking_seats_cancelled', payload, () => renderBookingSeatsCancelledEmail(payload), env);
}

export async function sendManualPaymentReceiptEmail(
  payload: ManualPaymentReceiptPayload,
  env: Env,
): Promise<void> {
  await deliver('manual_payment_receipt', payload, () => renderManualPaymentReceiptEmail(payload), env);
}

export async function sendAdminPaymentAlertEmail(
  payload: Omit<AdminPaymentAlertPayload, 'to'>,
  env: Env,
): Promise<void> {
  const recipients = (env.ADMIN_EMAILS ?? '')
    .split(',')
    .map((e) => e.trim())
    .filter(Boolean);
  if (recipients.length === 0) {
    console.warn('[email] ADMIN_EMAILS empty; skipping admin payment alert:', payload.subject);
    return;
  }
  await deliver(
    'admin_payment_alert',
    { ...payload, to: recipients },
    () => renderAdminPaymentAlertEmail({ ...payload, to: recipients }),
    env,
  );
}

export async function sendWaitlistEmail(
  payload: WaitlistEmailPayload,
  env: Env
): Promise<void> {
  await deliver('event_waitlist', payload, () => renderWaitlistEmail(payload), env);
}

export async function sendDdSubmissionEmail(
  payload: DdSubmissionEmailPayload,
  env: Env
): Promise<void> {
  await deliver('dd_submission', payload, () => renderDdSubmissionEmail(payload), env);
}
