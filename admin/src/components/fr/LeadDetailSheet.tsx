import { Link } from 'react-router-dom';
import { ChevronRight, Copy, MessageCircle, Phone, Trash2 } from 'lucide-react';
import { Dialog, DialogContent, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Button } from '@/components/ui/button';
import { StatusChip } from './StatusChip';
import { formatINR } from '@/lib/currency';
import { formatPhoneDisplay, telHref, whatsappDirectUrl } from '@/lib/whatsapp';
import { dropOffWhatsappMessage, leadStepMeta } from '@/lib/leadSteps';
import { toast } from 'sonner';

export interface MatchedLeadUser {
  id: string;
  name: string | null;
  email: string | null;
  is_community_host: boolean;
}

export interface LeadDetailItem {
  id: string;
  phone: string;
  name: string | null;
  email?: string | null;
  seats: number | null;
  event_id: string;
  last_step?: string | null;
  checkout_amount_inr?: number | null;
  payment_error?: string | null;
  source?: Record<string, unknown> | null;
  waitlist_at: string | null;
  created_at: string;
  updated_at?: string | null;
  events?: { name: string; date: string; ends_at?: string | null } | null;
  matched_user?: MatchedLeadUser | null;
}

interface LeadDetailSheetProps {
  lead: LeadDetailItem | null;
  kind: 'waitlist' | 'drop-off';
  /** Fallback event name when opened from EventDetail where `lead.events` may be omitted. */
  eventName?: string | null;
  eventDate?: string | null;
  /** 1-based FIFO position for waitlist rows. */
  queuePosition?: number | null;
  /** Available spots on the event (waitlist only). */
  spotsOpen?: number;
  isGuest?: boolean;
  onClose: () => void;
  onBookIn?: (lead: LeadDetailItem) => void;
  onRemove?: (lead: LeadDetailItem) => void;
}

function formatDateTimeIST(iso?: string | null): string {
  if (!iso) return '—';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '—';
  return new Intl.DateTimeFormat('en-IN', {
    day: 'numeric',
    month: 'short',
    hour: 'numeric',
    minute: '2-digit',
    hour12: true,
    timeZone: 'Asia/Kolkata',
  }).format(d);
}

function formatShortEventDate(iso?: string | null): string {
  if (!iso) return '';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '';
  return d.toLocaleDateString('en-IN', {
    weekday: 'short',
    day: 'numeric',
    month: 'short',
    timeZone: 'Asia/Kolkata',
  });
}

function formatSourceSummary(source: Record<string, unknown> | null | undefined): string | null {
  if (!source || typeof source !== 'object') return null;
  const parts: string[] = [];
  const utmSource = typeof source.utm_source === 'string' ? source.utm_source.trim() : '';
  const utmMedium = typeof source.utm_medium === 'string' ? source.utm_medium.trim() : '';
  const utmCampaign = typeof source.utm_campaign === 'string' ? source.utm_campaign.trim() : '';
  const referrer = typeof source.referrer === 'string' ? source.referrer.trim() : '';
  if (utmSource) parts.push(utmSource);
  if (utmMedium && utmMedium !== utmSource) parts.push(utmMedium);
  if (utmCampaign) parts.push(utmCampaign);
  if (parts.length === 0 && referrer) {
    try {
      parts.push(new URL(referrer).hostname.replace(/^www\./, ''));
    } catch {
      parts.push(referrer);
    }
  }
  return parts.length > 0 ? parts.join(' · ') : null;
}

export function LeadDetailSheet({
  lead,
  kind,
  eventName: eventNameProp,
  eventDate: eventDateProp,
  queuePosition,
  spotsOpen = 0,
  isGuest = false,
  onClose,
  onBookIn,
  onRemove,
}: LeadDetailSheetProps) {
  if (!lead) return null;

  const isWaitlist = kind === 'waitlist';
  const resolvedEventName = lead.events?.name || eventNameProp || 'Event';
  const resolvedEventDate = lead.events?.date || eventDateProp || null;
  const displayName = lead.name?.trim() || lead.matched_user?.name?.trim() || null;
  const email = lead.email?.trim() || lead.matched_user?.email?.trim() || null;
  const seats = lead.seats && lead.seats > 0 ? lead.seats : isWaitlist ? 1 : null;
  const firstName = displayName?.split(/\s+/)[0];
  const stepMeta = isWaitlist ? null : leadStepMeta(lead.last_step);
  const sourceLabel = formatSourceSummary(lead.source);

  const waMessage = isWaitlist
    ? spotsOpen > 0
      ? `Hi${firstName ? ` ${firstName}` : ''}! Good news — a spot opened up for ${resolvedEventName} at Board Game Company. Would you still like ${(seats ?? 1) === 1 ? 'a seat' : `${seats} seats`}?`
      : `Hi${firstName ? ` ${firstName}` : ''}! Checking in on your waitlist request for ${resolvedEventName} at Board Game Company.`
    : dropOffWhatsappMessage({ name: displayName, last_step: lead.last_step, seats }, resolvedEventName);

  const waHref = whatsappDirectUrl(lead.phone, waMessage);
  const callHref = telHref(lead.phone);

  const primaryTimestamp = isWaitlist ? (lead.waitlist_at || lead.created_at) : lead.created_at;
  const showUpdated = Boolean(
    lead.updated_at &&
    Math.abs(Date.parse(lead.updated_at) - Date.parse(primaryTimestamp)) > 60_000,
  );

  return (
    <Dialog open={Boolean(lead)} onOpenChange={(open) => { if (!open) onClose(); }}>
      <DialogContent className="sm:max-w-[460px] max-h-[88dvh] overflow-y-auto bg-[#FFF8F0] border-[#E8DECF] rounded-[16px] p-5 gap-4">
        <DialogHeader className="text-left space-y-1.5 pr-6">
          <div className="flex items-center gap-2 flex-wrap">
            <span className="fr-lbl">
              {isWaitlist
                ? queuePosition
                  ? `Waitlist · #${queuePosition} in line`
                  : 'Waitlist'
                : 'Drop-off'}
            </span>
            {isWaitlist && spotsOpen > 0 && (
              <StatusChip tone="teal">
                {spotsOpen} {spotsOpen === 1 ? 'spot' : 'spots'} open
              </StatusChip>
            )}
            {stepMeta && <StatusChip tone={stepMeta.tone}>{stepMeta.label}</StatusChip>}
          </div>
          <DialogTitle className="sg text-[22px] font-bold text-[#1A1A1A] leading-snug">
            {displayName || formatPhoneDisplay(lead.phone)}
          </DialogTitle>
          {displayName && (
            <div className="text-[14px] text-[#5E574C]">{formatPhoneDisplay(lead.phone)}</div>
          )}
        </DialogHeader>

        {/* Quick contact bar */}
        <div className="grid grid-cols-3 gap-2">
          <Button asChild variant="outline" size="sm">
            <a href={waHref} target="_blank" rel="noreferrer">
              <MessageCircle className="h-4 w-4" />
              WhatsApp
            </a>
          </Button>
          <Button asChild variant="outline" size="sm">
            <a href={callHref}>
              <Phone className="h-4 w-4" />
              Call
            </a>
          </Button>
          <Button
            type="button"
            variant="outline"
            size="sm"
            onClick={() => {
              navigator.clipboard?.writeText(lead.phone).then(() => toast.success('Phone copied'));
            }}
          >
            <Copy className="h-4 w-4" />
            Copy
          </Button>
        </div>

        {/* Returning player profile link (full admin only) */}
        {!isGuest && lead.matched_user && (
          <Link
            to={`/people/${lead.matched_user.id}`}
            onClick={onClose}
            className="fr-card-teal px-3.5 py-3 flex items-center justify-between gap-2 hover:opacity-95 transition-opacity"
          >
            <div className="min-w-0">
              <div className="text-[14px] font-semibold text-[#1F5048]">
                Returning player{lead.matched_user.is_community_host ? ' · Community host' : ''}
              </div>
              <div className="text-[13px] text-[#2D6E64]">View bookings, Guild plan &amp; store credit</div>
            </div>
            <ChevronRight className="h-4 w-4 text-[#1F5048] shrink-0" />
          </Link>
        )}

        {/* Full payment error callout for failed checkout drop-offs */}
        {!isWaitlist && lead.payment_error?.trim() && (
          <div className="rounded-[12px] border border-[#FECACA] bg-[#FEF2F2] px-3.5 py-2.5 text-[14px] text-[#7F1D1D]">
            <div className="text-[12px] font-bold uppercase tracking-wider text-[#991B1B] mb-0.5">
              Payment error
            </div>
            <div className="break-words">{lead.payment_error.trim()}</div>
          </div>
        )}

        {/* Details card */}
        <div className="fr-card p-3.5 space-y-2.5 text-[15px]">
          <div className="flex items-baseline justify-between gap-3">
            <span className="text-[#5E574C] shrink-0">Event</span>
            <span className="font-semibold text-right min-w-0">
              {!isGuest ? (
                <Link
                  to={`/events/${lead.event_id}`}
                  onClick={onClose}
                  className="hover:underline"
                >
                  {resolvedEventName}
                </Link>
              ) : (
                resolvedEventName
              )}
              {resolvedEventDate && (
                <span className="block text-[13px] font-normal text-[#5E574C]">
                  {formatShortEventDate(resolvedEventDate)}
                </span>
              )}
            </span>
          </div>

          <div className="flex items-baseline justify-between gap-3">
            <span className="text-[#5E574C] shrink-0">Phone</span>
            <span className="font-semibold sg">{formatPhoneDisplay(lead.phone)}</span>
          </div>

          {email && (
            <div className="flex items-baseline justify-between gap-3">
              <span className="text-[#5E574C] shrink-0">Email</span>
              <span className="font-semibold text-right break-all">{email}</span>
            </div>
          )}

          {seats !== null && (
            <div className="flex items-baseline justify-between gap-3">
              <span className="text-[#5E574C] shrink-0">{isWaitlist ? 'Seats wanted' : 'Seats'}</span>
              <span className="font-semibold sg">
                {seats} {seats === 1 ? 'seat' : 'seats'}
              </span>
            </div>
          )}

          {!isWaitlist && typeof lead.checkout_amount_inr === 'number' && lead.checkout_amount_inr > 0 && (
            <div className="flex items-baseline justify-between gap-3">
              <span className="text-[#5E574C] shrink-0">Checkout amount</span>
              <span className="font-semibold sg">{formatINR(lead.checkout_amount_inr)}</span>
            </div>
          )}

          <div className="flex items-baseline justify-between gap-3">
            <span className="text-[#5E574C] shrink-0">{isWaitlist ? 'Joined waitlist' : 'Started'}</span>
            <span className="font-semibold text-right">{formatDateTimeIST(primaryTimestamp)}</span>
          </div>

          {showUpdated && (
            <div className="flex items-baseline justify-between gap-3">
              <span className="text-[#5E574C] shrink-0">Last activity</span>
              <span className="font-semibold text-right">{formatDateTimeIST(lead.updated_at)}</span>
            </div>
          )}

          {sourceLabel && (
            <div className="flex items-baseline justify-between gap-3">
              <span className="text-[#5E574C] shrink-0">Came from</span>
              <span className="font-semibold text-right break-words">{sourceLabel}</span>
            </div>
          )}
        </div>

        {/* Footer actions */}
        {(onBookIn || onRemove) && (
          <div className="space-y-2 pt-1">
            {onBookIn && (
              <Button
                type="button"
                variant={isWaitlist && spotsOpen > 0 ? 'decision' : 'default'}
                className="w-full"
                onClick={() => {
                  const target = lead;
                  onClose();
                  onBookIn(target);
                }}
              >
                Book {firstName || 'them'} in
              </Button>
            )}
            {onRemove && (
              <Button
                type="button"
                variant="outline"
                className="w-full text-[#991B1B] border-[#FECACA] hover:bg-[#FEF2F2] hover:text-[#7F1D1D]"
                onClick={() => {
                  const target = lead;
                  onClose();
                  onRemove(target);
                }}
              >
                <Trash2 className="h-4 w-4" />
                {isWaitlist ? 'Remove from waitlist' : 'Dismiss drop-off'}
              </Button>
            )}
          </div>
        )}
      </DialogContent>
    </Dialog>
  );
}
