import type { SupabaseClient } from '@supabase/supabase-js';
import { getCommunityProfile } from './community';

// The WhatsApp group people are sent to once they're booked: the event's own
// (event_whatsapp_groups) if an admin set one, else the BGC group.
//
// An event's own link is private. Only hand it out for a confirmed booking.

export interface BookingGroup {
  url: string;
  /** True for the event's own group, false for the BGC one. */
  for_event: boolean;
}

/** Never throws: a failed read gives the BGC group, so a booking is never held up. */
export async function bookingGroup(
  supabase: SupabaseClient,
  env: { BGC_SITE_URL?: string },
  eventId: string | null | undefined,
): Promise<BookingGroup> {
  if (eventId) {
    try {
      const { data, error } = await supabase
        .from('event_whatsapp_groups')
        .select('group_url')
        .eq('event_id', eventId)
        .maybeSingle();
      if (error) throw new Error(error.message);
      if (data?.group_url) return { url: data.group_url, for_event: true };
    } catch (err) {
      console.error('[whatsapp-group] event group not read, using the BGC one', err);
    }
  }
  return { url: (await getCommunityProfile(supabase, env)).whatsapp_group, for_event: false };
}

export async function bookingGroupForRegistration(
  supabase: SupabaseClient,
  env: { BGC_SITE_URL?: string },
  registrationId: string,
): Promise<BookingGroup> {
  let eventId: string | null = null;
  try {
    const { data, error } = await supabase
      .from('registrations')
      .select('event_id')
      .eq('id', registrationId)
      .maybeSingle();
    if (error) throw new Error(error.message);
    eventId = data?.event_id ?? null;
  } catch (err) {
    console.error('[whatsapp-group] booking not read, using the BGC group', err);
  }
  return bookingGroup(supabase, env, eventId);
}

/**
 * What an admin typed → the link to store, null for blank, undefined if there's
 * no group link in it. WhatsApp's own share button copies a whole sentence, so
 * the link is picked out of whatever was pasted.
 */
export function readGroupLink(typed: unknown): string | null | undefined {
  const text = typeof typed === 'string' ? typed.trim() : '';
  if (!text) return null;
  const path = /\bchat\.whatsapp\.com(\/[^\s<>"']+)/i.exec(text)?.[1].replace(/[.,;:!)\]/]+$/, '');
  return path && path.length <= 250 ? `https://chat.whatsapp.com${path}` : undefined;
}
