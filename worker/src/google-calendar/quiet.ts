import type { SupabaseClient } from '@supabase/supabase-js';
import { inviteBody, inviteHash, type OnlineDetails, type OnlineEvent } from './invite';

// "Save without emailing". The sync runs later and may retry, so the choice is
// stored as the hash of the invite it was made for (migration 047).

interface SavedDetails extends OnlineDetails {
  calendar_event_id: string | null;
  content_hash: string | null;
  quiet_hash: string | null;
}

export const QUIET_NOT_READY = 'An earlier change to this invite is still waiting to go out, so this can\'t be saved without emailing yet. Try again in a few minutes, or choose "Save and send".';
const NOT_CHECKED = 'Couldn\'t check the calendar invite, so nothing was saved. Try again.';

const hashOf = (event: OnlineEvent, details: OnlineDetails) => inviteHash(inviteBody(event, details));

async function load(supabase: SupabaseClient, eventId: string): Promise<{ event: OnlineEvent; details: SavedDetails } | null> {
  const [event, details] = await Promise.all([
    supabase.from('events')
      .select('id, name, description, date, end_date, ends_at, is_all_day, is_online, venue_name, externally_managed')
      .eq('id', eventId).maybeSingle(),
    supabase.from('event_online_details')
      .select('join_url, instructions, calendar_event_id, content_hash, quiet_hash')
      .eq('event_id', eventId).maybeSingle(),
  ]);
  const error = event.error ?? details.error;
  if (error) throw new Error(error.message);
  if (!event.data?.is_online || !details.data) return null;
  return { event: event.data as OnlineEvent, details: details.data as SavedDetails };
}

/**
 * Quiet only works on top of an invite people already have. If an earlier
 * change is still to be emailed, going quiet now would swallow that email too.
 */
const upToDate = (details: SavedDetails, hash: string) =>
  Boolean(details.calendar_event_id) && (details.content_hash === hash || details.quiet_hash === hash);

export async function canSaveQuietly(supabase: SupabaseClient, eventId: string): Promise<boolean> {
  const saved = await load(supabase, eventId);
  return saved ? upToDate(saved.details, await hashOf(saved.event, saved.details)) : false;
}

/**
 * Call before saving an event, so a sync landing right after the save already
 * knows whether to email people. Returns why the save can't go ahead, or null.
 */
export async function noteInviteChange(
  supabase: SupabaseClient,
  eventId: string,
  eventChanges: Partial<Record<keyof OnlineEvent, unknown>>,
  detailChanges: Partial<OnlineDetails>,
  quiet: boolean,
): Promise<{ error: string; status: number } | null> {
  try {
    const saved = await load(supabase, eventId);
    if (!saved) return quiet ? { error: QUIET_NOT_READY, status: 409 } : null;
    const { event, details } = saved;
    const before = await hashOf(event, details);
    const after = await hashOf({ ...event, ...eventChanges } as OnlineEvent, { ...details, ...detailChanges });
    if (after === before) return null;
    if (quiet && !upToDate(details, before)) return { error: QUIET_NOT_READY, status: 409 };

    const quietHash = quiet ? after : null;
    if (quietHash === details.quiet_hash) return null;
    const { error } = await supabase.from('event_online_details').update({ quiet_hash: quietHash }).eq('event_id', eventId);
    if (error) throw new Error(error.message);
    return null;
  } catch (err) {
    console.error('[google-calendar] could not note an invite change:', err instanceof Error ? err.message : err);
    // An ordinary save doesn't depend on this, so don't hold it up.
    return quiet ? { error: NOT_CHECKED, status: 500 } : null;
  }
}
