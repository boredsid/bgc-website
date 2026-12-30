import type { SupabaseClient } from '@supabase/supabase-js';
import type { SummaryCard } from './summary';

// Home → Needs you, for online events: things that would leave someone who
// booked without a way in.

const LINK_WARNING_MS = 48 * 3_600_000;

export interface OnlineEventNeeds {
  /** When Google was last connected, so a new disconnection can be told from the last one. */
  calendar_connected_at: string | null;
  /** True when invites have stopped and an online event is coming up. */
  calendar_disconnected: boolean;
  events: Array<{
    event_id: string;
    event_name: string;
    event_date: string;
    problem: 'no_link' | 'invites_failing';
    /** Seats booked, so the row can say how many people are affected. */
    seats: number;
    detail: string | null;
  }>;
}

export async function loadOnlineEventNeeds(
  supabase: SupabaseClient,
  upcoming: SummaryCard[],
  now: number,
): Promise<OnlineEventNeeds | null> {
  const online = upcoming.filter((c) => c.event.is_online && !c.event.externally_managed);
  if (online.length === 0) return null;

  const [details, connection] = await Promise.all([
    supabase.from('event_online_details').select('event_id, join_url, needs_sync, last_error').in('event_id', online.map((c) => c.event.id)),
    supabase.from('google_calendar_connection').select('status, connected_at').single(),
  ]);
  if (details.error || connection.error) throw new Error((details.error ?? connection.error)!.message);

  const byEvent = new Map((details.data ?? []).map((d) => [d.event_id, d]));
  const disconnected = connection.data?.status !== 'connected';
  const events: OnlineEventNeeds['events'] = [];
  for (const card of online) {
    const row = byEvent.get(card.event.id);
    const about = {
      event_id: card.event.id, event_name: card.event.name, event_date: card.event.date, seats: card.totals.confirmed,
    };
    if (!row?.join_url && card.totals.confirmed > 0 && Date.parse(card.event.date) - now < LINK_WARNING_MS) {
      events.push({ ...about, problem: 'no_link', detail: null });
    }
    // While disconnected every invite is waiting; one row about that is enough.
    if (row?.last_error && !disconnected) events.push({ ...about, problem: 'invites_failing', detail: row.last_error });
  }
  return disconnected || events.length
    ? { calendar_disconnected: disconnected, calendar_connected_at: connection.data?.connected_at ?? null, events }
    : null;
}
