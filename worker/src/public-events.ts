import type { SupabaseClient } from '@supabase/supabase-js';
import { eventPlace } from './event-place';

// Upcoming published events as anyone may see them, with live spots. Shared by
// MCP's list_events and the Instagram bot.

interface RawOption { value: string; price?: number; capacity?: number }
interface RawQuestion { id: string; label: string; type: string; required?: boolean; options?: RawOption[] }

export interface PublicEventOption {
  value: string;
  /** When set, replaces the event's base price (see worker/src/pricing.ts). */
  price_inr: number | null;
  /** Null when the option has no limit of its own. */
  spots_left: number | null;
}

export interface PublicEventChoice {
  id: string;
  label: string;
  options: PublicEventOption[];
}

/** For anything that answers questions about events. The link itself is never public. */
export const ONLINE_JOINING_NOTE =
  'This event is online. The joining link comes in a Google Calendar invite from hello@boardgamecompany.in, sent to the email on the booking once it is confirmed. The link cannot be shared any other way.';

export interface PublicEvent {
  id: string;
  name: string;
  description: string | null;
  date: string;
  end_date: string | null;
  is_all_day: boolean;
  is_online: boolean;
  /** "Zolives, Indiranagar", or "Online · Discord". */
  venue: string;
  price: number;
  price_includes: string | null;
  spots_remaining: number;
  guild_path_exclusive: boolean;
  replay_pass_free: boolean;
  externally_managed: boolean;
  external_registration_url: string | null;
  /** Questions with a list of options: usually the games on the table. */
  choices: PublicEventChoice[];
  notes: string | null;
}

/** "Nothing on" and "couldn't find out" must never look the same. */
export type Loaded<T> = { ok: true; data: T } | { ok: false };

type AnsweredSeats = { seats: number; custom_answers?: unknown };

/** Seats taken per option, for each question where an option has a limit. */
export function countOptionSeats(
  questions: Array<{ id: string; options?: Array<{ capacity?: number }> }> | null,
  registrations: AnsweredSeats[],
): Record<string, Record<string, number>> {
  const counts: Record<string, Record<string, number>> = {};
  for (const q of questions ?? []) {
    if (!q.options?.some((o) => o.capacity !== undefined)) continue;
    counts[q.id] = {};
    for (const reg of registrations) {
      const val = (reg.custom_answers as Record<string, string> | null)?.[q.id];
      if (val) counts[q.id][val] = (counts[q.id][val] || 0) + reg.seats;
    }
  }
  return counts;
}

export async function loadUpcomingEvents(
  supabase: SupabaseClient,
  now: Date = new Date(),
): Promise<Loaded<PublicEvent[]>> {
  const { data: events, error } = await supabase
    .from('events')
    .select('id, name, description, date, end_date, is_all_day, ends_at, is_online, venue_name, venue_area, price, price_includes, capacity, guild_path_exclusive, replay_pass_free, custom_questions, llm_notes, externally_managed, external_registration_url')
    .eq('is_published', true)
    // ends_at is 23:59:59 IST of the event's last day, so comparing the
    // exact instant keeps today's events listed until Bangalore midnight.
    .gte('ends_at', now.toISOString())
    .order('date', { ascending: true });
  if (error || !events) {
    console.error('[public-events] events lookup failed', error?.message);
    return { ok: false };
  }
  if (events.length === 0) return { ok: true, data: [] };

  const { data: regs, error: regsError } = await supabase
    .from('registrations')
    .select('event_id, seats, custom_answers')
    .in('event_id', events.map((e) => e.id))
    .neq('payment_status', 'cancelled');
  // Without the bookings every event would look wide open.
  if (regsError || !regs) {
    console.error('[public-events] bookings lookup failed', regsError?.message);
    return { ok: false };
  }

  return {
    ok: true,
    data: events.map((e) => {
      const eventRegs = regs.filter((r) => r.event_id === e.id);
      const questions = (e.custom_questions || []) as RawQuestion[];
      const optionSeats = countOptionSeats(questions, eventRegs);
      const taken = eventRegs.reduce((sum, r) => sum + r.seats, 0);
      return {
        id: e.id,
        name: e.name,
        description: e.description,
        date: e.date,
        end_date: e.end_date,
        is_all_day: e.is_all_day,
        is_online: !!e.is_online,
        venue: eventPlace(e),
        price: e.price,
        price_includes: e.price_includes,
        spots_remaining: Math.max(0, e.capacity - taken),
        guild_path_exclusive: e.guild_path_exclusive,
        replay_pass_free: e.replay_pass_free,
        externally_managed: e.externally_managed,
        external_registration_url: e.external_registration_url,
        choices: questions
          .filter((q) => q.options?.length)
          .map((q) => ({
            id: q.id,
            label: q.label,
            options: q.options!.map((o) => ({
              value: o.value,
              price_inr: o.price ?? null,
              spots_left: o.capacity === undefined || o.capacity === null
                ? null
                : Math.max(0, o.capacity - (optionSeats[q.id]?.[o.value] || 0)),
            })),
          })),
        notes: e.llm_notes,
      };
    }),
  };
}
