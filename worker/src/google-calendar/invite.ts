import { WHATSAPP_NUMBER_DISPLAY, formatEventWhen } from '../email-templates';
import { spellOutLinks } from '../event-links';
import { eventPlace } from '../event-place';
import { sha256Hex } from '../secret-box';
import { CALENDAR_ACCOUNT } from './connection';

// What the calendar invite says.

export interface OnlineEvent {
  id: string;
  name: string;
  description: string | null;
  date: string;
  end_date: string | null;
  ends_at: string;
  is_all_day: boolean;
  is_online: boolean;
  venue_name: string | null;
  externally_managed: boolean;
}

export interface OnlineDetails { join_url: string | null; instructions: string | null }

const TIME_ZONE = 'Asia/Kolkata';
const IST_MS = 5.5 * 3_600_000;
const DAY_MS = 86_400_000;
/** Matches the length the event editor suggests. */
const DEFAULT_HOURS = 3;

/** Google accepts letters a to v and digits, which a UUID without its dashes satisfies. */
export const calendarEventId = (eventId: string) => eventId.replace(/-/g, '').toLowerCase();

const istDay = (ms: number) => new Date(ms + IST_MS).toISOString().slice(0, 10);

function timing(event: OnlineEvent) {
  const start = Date.parse(event.date);
  const end = event.end_date ? Date.parse(event.end_date) : NaN;
  // Clearing the other form as well, so an event can switch between the two.
  if (event.is_all_day) {
    return {
      start: { date: istDay(start), dateTime: null, timeZone: null },
      // Google's last day is the day after the event ends.
      end: { date: istDay((end >= start ? end : start) + DAY_MS), dateTime: null, timeZone: null },
    };
  }
  const finish = end > start ? end : start + DEFAULT_HOURS * 3_600_000;
  return {
    start: { dateTime: new Date(start).toISOString(), timeZone: TIME_ZONE, date: null },
    end: { dateTime: new Date(finish).toISOString(), timeZone: TIME_ZONE, date: null },
  };
}

function description(event: OnlineEvent, details: OnlineDetails): string {
  const when = formatEventWhen(event);
  const parts = [
    details.join_url
      ? `JOINING LINK\n${details.join_url}`
      : 'JOINING LINK\nIt will be added here before the event.',
    `WHEN\n${when.dateStr} · ${when.timeStr}${event.is_all_day ? '' : ' IST (India time)'}`,
  ];
  if (details.instructions?.trim()) parts.push(`HOW TO JOIN\n${details.instructions.trim()}`);
  if (event.description?.trim()) parts.push(`ABOUT THIS EVENT\n${spellOutLinks(event.description.trim())}`);
  parts.push(
    'Please keep the link to yourself and the people on your booking.',
    `Can't make it, or need help? Email ${CALENDAR_ACCOUNT} or WhatsApp ${WHATSAPP_NUMBER_DISPLAY}. Replying No here doesn't cancel your booking.`,
  );
  return parts.join('\n\n');
}

export function inviteBody(event: OnlineEvent, details: OnlineDetails) {
  return {
    summary: event.name,
    location: eventPlace(event),
    description: description(event, details),
    ...timing(event),
    guestsCanSeeOtherGuests: false,
    guestsCanInviteOthers: false,
    guestsCanModify: false,
  };
}

export const inviteHash = (body: ReturnType<typeof inviteBody>) => sha256Hex(JSON.stringify(body));
