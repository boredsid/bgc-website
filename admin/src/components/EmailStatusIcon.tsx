import { Loader2, MailCheck, MailX, Minus } from 'lucide-react';
import { cn } from '@/lib/utils';
import type { EmailStatus } from '@/lib/types';

// Cloudflare Workers cut off ctx.waitUntil 30s after the response, so a row
// still marked "sending" after 2 minutes was interrupted before finishing.
export const SENDING_TIMEOUT_MS = 2 * 60_000;

export type ResolvedEmailState = 'sent' | 'sending' | 'failed' | 'none' | 'unknown';

export interface EmailStatusSource {
  email_status?: EmailStatus | null;
  email?: string | null;
  email_sent_at?: string | null;
  email_error?: string | null;
  created_at?: string | null;
}

export interface ResolvedEmailInfo {
  state: ResolvedEmailState;
  label: string;
  detail: string | null;
  tooltip: string;
  sortRank: number;
}

function formatSentAt(iso: string | null | undefined): string | null {
  if (!iso) return null;
  const ms = Date.parse(iso);
  if (Number.isNaN(ms)) return null;
  return new Intl.DateTimeFormat('en-IN', {
    timeZone: 'Asia/Kolkata',
    day: 'numeric',
    month: 'short',
    hour: 'numeric',
    minute: '2-digit',
  }).format(new Date(ms));
}

export function resolveEmailStatus(
  source: EmailStatusSource,
  now = Date.now(),
): ResolvedEmailInfo {
  const status = source.email_status ?? null;

  if (status === 'sent') {
    const sentAt = formatSentAt(source.email_sent_at);
    return {
      state: 'sent',
      label: 'Email sent',
      detail: sentAt,
      tooltip: sentAt ? `Registration email sent (${sentAt})` : 'Registration email sent',
      sortRank: 2,
    };
  }

  if (status === 'sending') {
    const createdMs = source.created_at ? Date.parse(source.created_at) : Number.NaN;
    if (!Number.isNaN(createdMs) && now - createdMs > SENDING_TIMEOUT_MS) {
      return {
        state: 'failed',
        label: 'Email failed',
        detail: 'Timed out before finishing',
        tooltip: 'Registration email failed — timed out before finishing',
        sortRank: 0,
      };
    }
    return {
      state: 'sending',
      label: 'Sending email…',
      detail: null,
      tooltip: 'Sending registration email…',
      sortRank: 1,
    };
  }

  if (status === 'failed') {
    const reason = source.email_error?.trim() || null;
    return {
      state: 'failed',
      label: 'Email failed',
      detail: reason,
      tooltip: reason ? `Registration email failed: ${reason}` : 'Registration email failed',
      sortRank: 0,
    };
  }

  if (!source.email) {
    return {
      state: 'none',
      label: 'No email',
      detail: 'No email address on file',
      tooltip: 'No email address on file',
      sortRank: 3,
    };
  }

  return {
    state: 'unknown',
    label: 'Not tracked',
    detail: 'Registered before email tracking was added',
    tooltip: 'Email status not tracked (registered before tracking was added)',
    sortRank: 4,
  };
}

interface Props {
  status?: EmailStatus | null;
  email?: string | null;
  sentAt?: string | null;
  error?: string | null;
  createdAt?: string | null;
  now?: number;
  className?: string;
}

const badgeStyles: Record<ResolvedEmailState, string> = {
  sent: 'bg-status-confirmed text-status-confirmed-foreground',
  sending: 'bg-status-pending text-status-pending-foreground',
  failed: 'bg-status-cancelled text-status-cancelled-foreground',
  none: 'bg-muted text-muted-foreground',
  unknown: 'text-muted-foreground/60',
};

export function EmailStatusIcon({
  status,
  email,
  sentAt,
  error,
  createdAt,
  now,
  className,
}: Props) {
  const info = resolveEmailStatus(
    {
      email_status: status,
      email,
      email_sent_at: sentAt,
      email_error: error,
      created_at: createdAt,
    },
    now,
  );

  return (
    <span
      role="img"
      aria-label={info.tooltip}
      title={info.tooltip}
      data-email-status={info.state}
      className={cn(
        'inline-flex h-6 w-6 shrink-0 items-center justify-center rounded-full',
        badgeStyles[info.state],
        className,
      )}
    >
      {info.state === 'sent' && <MailCheck className="h-3.5 w-3.5" aria-hidden="true" />}
      {info.state === 'sending' && <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />}
      {info.state === 'failed' && <MailX className="h-3.5 w-3.5" aria-hidden="true" />}
      {(info.state === 'none' || info.state === 'unknown') && (
        <Minus className="h-3.5 w-3.5" aria-hidden="true" />
      )}
    </span>
  );
}
