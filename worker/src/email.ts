import type { SupabaseClient } from '@supabase/supabase-js';
import type { Env } from './index';
import {
  renderAdminPaymentAlertEmail,
  bookingIsConfirmed,
  renderBookingSeatsCancelledEmail,
  renderCorporateEnquiryAckEmail,
  renderInstagramAlertEmail,
  type InstagramAlertPayload,
  renderCorporateEnquiryAlertEmail,
  renderDdSubmissionEmail,
  renderEventRegistrationEmail,
  renderGuildPurchaseEmail,
  renderManualPaymentReceiptEmail,
  renderRefundEmail,
  renderCalendarAlertEmail,
  renderJoinReminderEmail,
  renderOnlineCancelledEmail,
  renderWaitlistEmail,
  type JoinReminderPayload,
  type OnlineCancelledPayload,
  type AdminPaymentAlertPayload,
  type BookingSeatsCancelledEmailPayload,
  type CorporateEnquiryEmailInfo,
  type DdSubmissionEmailPayload,
  type EventEmailPayload,
  type GuildPurchaseEmailPayload,
  type ManualPaymentReceiptPayload,
  type RefundEmailPayload,
  type RenderedEmail,
  type WaitlistEmailPayload,
} from './email-templates';
import { redactEmails, sendViaResend } from './resend';
import { bookingGroupForRegistration } from './whatsapp-group';

export interface EmailDeliveryResult {
  ok: boolean;
  provider?: 'resend';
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

type EmailType =
  | 'event_registration'
  | 'guild_purchase'
  | 'event_waitlist'
  | 'dd_submission'
  | 'payment_refund'
  | 'booking_seats_cancelled'
  | 'manual_payment_receipt'
  | 'admin_payment_alert'
  | 'corporate_enquiry_alert'
  | 'corporate_enquiry_ack'
  | 'instagram_alert'
  | 'online_booking_cancelled'
  | 'online_join_reminder'
  | 'calendar_alert';

// The Resend API key, trimmed (a pasted secret can carry a trailing newline,
// which would make every request's Authorization header invalid).
function resendKey(env: Env): string | null {
  const key = (env.RESEND_API_KEY ?? '').trim();
  return key || null;
}

async function deliver(
  type: EmailType,
  render: () => RenderedEmail,
  env: Env,
): Promise<EmailDeliveryResult> {
  const apiKey = resendKey(env);
  if (!apiKey) {
    console.error(`[email] RESEND_API_KEY is not set; email not sent type=${type}`);
    return { ok: false, error: 'Email service not configured' };
  }

  let rendered: RenderedEmail;
  try {
    rendered = render();
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    const redacted = redactEmails(msg);
    console.error(`[email] could not render ${type}: ${redacted}`);
    return { ok: false, error: `Could not render email: ${redacted}` };
  }

  const result = await sendViaResend(apiKey, rendered, type);
  if (result.ok) {
    console.log(`[email] sent via resend type=${type} id=${result.id ?? 'unknown'}`);
    return { ok: true, provider: 'resend' };
  }

  const error = result.error || (result.status ? `Resend HTTP ${result.status}` : 'Resend request failed');
  const note = result.ambiguous ? ' (outcome unknown)' : '';
  console.error(
    `[email] email not sent type=${type} status=${result.status ?? 'no response'} ${error}${note}`.trim(),
  );
  return { ok: false, error };
}

export async function sendEventRegistrationEmail(
  payload: EventEmailPayload,
  env: Env,
): Promise<void> {
  await deliver('event_registration', () => renderEventRegistrationEmail(payload), env);
}

/**
 * Sends a registration confirmation email, with the WhatsApp group once the
 * booking is confirmed, and records the outcome (`sent` / `failed`, timestamp, and redacted error) on the registration row.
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
    const group = bookingIsConfirmed(payload)
      ? await bookingGroupForRegistration(supabase, env, registrationId)
      : null;
    result = await deliver('event_registration', () => renderEventRegistrationEmail({ ...payload, whatsapp_group: group }), env);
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
  env: Env,
): Promise<void> {
  await deliver('guild_purchase', () => renderGuildPurchaseEmail(payload), env);
}

export async function sendGuildPurchaseEmailTracked(
  supabase: SupabaseClient,
  guildMemberId: string,
  payload: GuildPurchaseEmailPayload,
  env: Env,
): Promise<EmailDeliveryResult> {
  let result: EmailDeliveryResult;
  try {
    result = await deliver('guild_purchase', () => renderGuildPurchaseEmail(payload), env);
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
  await deliver('payment_refund', () => renderRefundEmail(payload), env);
}

export async function sendBookingSeatsCancelledEmail(
  payload: BookingSeatsCancelledEmailPayload,
  env: Env,
): Promise<void> {
  await deliver('booking_seats_cancelled', () => renderBookingSeatsCancelledEmail(payload), env);
}

export async function sendManualPaymentReceiptEmail(
  payload: ManualPaymentReceiptPayload,
  env: Env,
): Promise<void> {
  await deliver('manual_payment_receipt', () => renderManualPaymentReceiptEmail(payload), env);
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
    () => renderAdminPaymentAlertEmail({ ...payload, to: recipients }),
    env,
  );
}

export async function sendWaitlistEmail(
  payload: WaitlistEmailPayload,
  env: Env,
): Promise<void> {
  await deliver('event_waitlist', () => renderWaitlistEmail(payload), env);
}

export async function sendDdSubmissionEmail(
  payload: DdSubmissionEmailPayload,
  env: Env,
): Promise<void> {
  await deliver('dd_submission', () => renderDdSubmissionEmail(payload), env);
}

function splitEmails(list: string | undefined): string[] {
  return (list ?? '')
    .split(',')
    .map((e) => e.trim())
    .filter(Boolean);
}

/** Tell the team about a new /corporate enquiry. Goes to CORPORATE_ENQUIRY_EMAILS, else ADMIN_EMAILS. */
export async function sendCorporateEnquiryAlertEmail(
  enquiry: CorporateEnquiryEmailInfo,
  env: Env,
): Promise<void> {
  const override = splitEmails(env.CORPORATE_ENQUIRY_EMAILS);
  const recipients = override.length > 0 ? override : splitEmails(env.ADMIN_EMAILS);
  if (recipients.length === 0) {
    console.warn('[email] no recipients for corporate enquiry alert');
    return;
  }
  await deliver('corporate_enquiry_alert', () => renderCorporateEnquiryAlertEmail({ to: recipients, enquiry }), env);
}

/** Thank the person who sent a /corporate enquiry, with the pitch deck link. */
export async function sendCorporateEnquiryAckEmail(
  enquiry: CorporateEnquiryEmailInfo,
  env: Env,
): Promise<void> {
  const site = (env.BGC_SITE_URL || 'https://boardgamecompany.in').replace(/\/$/, '');
  await deliver(
    'corporate_enquiry_ack',
    () => renderCorporateEnquiryAckEmail({ to: enquiry.email, enquiry, deck_url: `${site}/bgc-corporate-deck.pdf` }),
    env,
  );
}

/** Tell the team the Instagram bot needs them. Goes to `override`, else ADMIN_EMAILS. */
export async function sendInstagramAlertEmail(
  alert: Omit<InstagramAlertPayload, 'to'>,
  override: string[],
  env: Env,
): Promise<boolean> {
  const recipients = override.length > 0 ? override : splitEmails(env.ADMIN_EMAILS);
  if (recipients.length === 0) {
    console.warn('[email] no recipients for instagram alert');
    return false;
  }
  return (await deliver('instagram_alert', () => renderInstagramAlertEmail({ ...alert, to: recipients }), env)).ok;
}

export async function sendOnlineCancelledEmail(payload: OnlineCancelledPayload, env: Env): Promise<void> {
  await deliver('online_booking_cancelled', () => renderOnlineCancelledEmail(payload), env);
}

export async function sendJoinReminderEmail(payload: JoinReminderPayload, env: Env): Promise<boolean> {
  return (await deliver('online_join_reminder', () => renderJoinReminderEmail(payload), env)).ok;
}

/** Tell the team that calendar invites have stopped. */
export async function sendCalendarAlertEmail(env: Env): Promise<void> {
  const recipients = splitEmails(env.ADMIN_EMAILS);
  if (recipients.length) await deliver('calendar_alert', () => renderCalendarAlertEmail(recipients), env);
}
