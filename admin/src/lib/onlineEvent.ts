/** What GET /api/admin/events/:id/invite returns (worker/src/google-calendar/admin.ts). */
export interface EventInvite {
  connection: 'connected' | 'needs_reconnect' | 'not_connected';
  join_url: string | null;
  instructions: string | null;
  needs_sync: boolean;
  /** Whether a change can be saved without Google emailing everyone. */
  can_save_quietly: boolean;
  last_synced_at: string | null;
  last_error: string | null;
  /** One invite per address, however many bookings share it. */
  people: number;
  invited: number;
  replies: { yes: number; no: number; maybe: number } | null;
  missing_email: Array<{ id: string; name: string }>;
  refused: Array<{ email: string; registration_id: string | null }>;
}

export interface CalendarConnection {
  configured: boolean;
  status: 'connected' | 'needs_reconnect' | 'not_connected';
  account_email: string | null;
  connected_by: string | null;
  last_error: string | null;
  /** Online events with changes that haven't reached Google yet. */
  waiting: number;
}

/** What the Google sign-in reports back as `?google=`. */
export const CALENDAR_RESULTS: Record<string, { ok: boolean; text: string }> = {
  connected: { ok: true, text: 'Google Calendar is connected. Any waiting invites are going out now.' },
  cancelled: { ok: false, text: 'The Google sign-in was cancelled, so nothing changed.' },
  expired: { ok: false, text: 'That sign-in took too long. Tap Connect to try again.' },
  wrong_account: { ok: false, text: 'That was a different Google account. Sign in as hello@boardgamecompany.in and try again.' },
  missing_permission: { ok: false, text: 'Google didn’t give permission to manage calendar events. Try again and tick the calendar box.' },
  failed: { ok: false, text: 'Google didn’t finish the sign-in. Try again in a minute.' },
};

/** Google Calendar allows 200 guests on one event. */
export const ONLINE_MAX_SEATS = 200;

export const ONLINE_PLATFORMS = ['Discord', 'Board Game Arena', 'Google Meet', 'Zoom'];

type Placed = { is_online?: boolean | null; venue_name?: string | null };

/** "Online · Discord" for an online event, else the venue. Mirrors worker/src/event-place.ts. */
export function eventPlace(event: Placed): string {
  if (event.is_online) return event.venue_name ? `Online · ${event.venue_name}` : 'Online';
  return event.venue_name ?? '';
}

const JOIN_HOSTS = /\b(discord\.gg|discord\.com\/invite|meet\.google\.com|zoom\.us\/|boardgamearena\.com\/table)/i;

/** Spots a joining link typed somewhere the public, or the bot, can read. */
export function leaksJoinLink(text: string | null | undefined, joinUrl: string | null | undefined): boolean {
  if (!text) return false;
  const link = joinUrl?.trim().replace(/^https:\/\//i, '');
  return JOIN_HOSTS.test(text) || Boolean(link && text.includes(link));
}

/** The parts of an event that are written into the calendar invite. */
export const INVITE_FIELDS = [
  'name', 'description', 'date', 'end_date', 'is_all_day', 'venue_name', 'join_url', 'join_instructions',
] as const;

export const peopleCount = (n: number) => `${n} ${n === 1 ? 'person' : 'people'}`;
