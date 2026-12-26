import type { Env } from '../index';
import { getSupabase } from '../supabase';
import { jsonResponse } from '../validation';
import { getEvent } from './api';
import { connectionSummary, disconnect, getAccessToken, googleClient } from './connection';
import { calendarEventId } from './invite';
import { canSaveQuietly } from './quiet';
import { syncOnlineEvent } from './sync';

// What Admin shows about calendar invites. Never returns the Google sign-in.

export async function handleCalendarConnection(env: Env): Promise<Response> {
  const supabase = getSupabase(env);
  const [connection, waiting] = await Promise.all([
    connectionSummary(supabase),
    supabase.from('event_online_details').select('event_id', { count: 'exact', head: true }).eq('needs_sync', true),
  ]);
  return jsonResponse({ configured: Boolean(googleClient(env)), ...connection, waiting: waiting.count ?? 0 });
}

export async function handleCalendarDisconnect(env: Env): Promise<Response> {
  await disconnect(getSupabase(env), env);
  return jsonResponse({ ok: true });
}

interface BookingRow { id: string; name: string; email: string | null }

/**
 * Who has the invite, for the event page. Also answers "who would be invited?"
 * for an in-person event that is about to be switched online.
 */
export async function handleEventInvite(eventId: string, env: Env): Promise<Response> {
  const supabase = getSupabase(env);
  const [bookings, details, guests, connection, canBeQuiet] = await Promise.all([
    supabase.from('registrations').select('id, name, email').eq('event_id', eventId).eq('payment_status', 'confirmed'),
    supabase.from('event_online_details')
      .select('join_url, instructions, calendar_event_id, needs_sync, last_synced_at, last_error')
      .eq('event_id', eventId).maybeSingle(),
    supabase.from('event_calendar_guests').select('email, invited_at, last_error').eq('event_id', eventId),
    connectionSummary(supabase),
    canSaveQuietly(supabase, eventId).catch(() => false),
  ]);
  const failed = bookings.error ?? details.error ?? guests.error;
  if (failed) {
    console.error('[google-calendar] invite status failed:', failed.message);
    return jsonResponse({ error: 'Couldn\'t load the calendar invite. Try again.' }, 500);
  }

  const confirmed = (bookings.data ?? []) as BookingRow[];
  const emails = new Set(confirmed.map((b) => b.email?.trim().toLowerCase()).filter(Boolean));
  const ours = (guests.data ?? []) as Array<{ email: string; invited_at: string | null; last_error: string | null }>;

  return jsonResponse({
    connection: connection.status,
    join_url: details.data?.join_url ?? null,
    instructions: details.data?.instructions ?? null,
    needs_sync: details.data?.needs_sync ?? false,
    /** Whether a change can be saved without Google emailing everyone. */
    can_save_quietly: canBeQuiet,
    last_synced_at: details.data?.last_synced_at ?? null,
    last_error: details.data?.last_error ?? null,
    /** One invite per address, however many bookings share it. */
    people: emails.size,
    invited: ours.filter((g) => g.invited_at && emails.has(g.email)).length,
    replies: details.data?.calendar_event_id ? await loadReplies(env, eventId) : null,
    missing_email: confirmed.filter((b) => !b.email?.trim()).map((b) => ({ id: b.id, name: b.name })),
    refused: ours.filter((g) => g.last_error).map((g) => ({
      email: g.email,
      registration_id: confirmed.find((b) => b.email?.trim().toLowerCase() === g.email)?.id ?? null,
    })),
  });
}

/** Asked of Google each time, since replies don't reach us. Null if it can't say. */
async function loadReplies(env: Env, eventId: string): Promise<{ yes: number; no: number; maybe: number } | null> {
  try {
    const token = await getAccessToken(getSupabase(env), env);
    const res = token ? await getEvent(token, calendarEventId(eventId)) : null;
    if (!res?.ok) return null;
    const count = (status: string) =>
      (res.data.attendees ?? []).filter((a) => !a.organizer && !a.self && a.responseStatus === status).length;
    return { yes: count('accepted'), no: count('declined'), maybe: count('tentative') };
  } catch (err) {
    console.error('[google-calendar] could not load replies', err);
    return null;
  }
}

/** "Sync now". Checks everything again, including addresses Google refused before. */
export async function handleEventInviteSync(eventId: string, env: Env): Promise<Response> {
  const supabase = getSupabase(env);
  const token = await getAccessToken(supabase, env);
  if (!token) {
    return jsonResponse({ error: 'Google Calendar isn\'t connected. Connect it first, then sync again.', code: 'not_connected' }, 409);
  }
  const { error } = await supabase.rpc('online_event_request_sync', { p_event_id: eventId });
  if (error) {
    console.error('[google-calendar] could not request a sync:', error.message);
    return jsonResponse({ error: 'Couldn\'t start the sync. Try again.' }, 500);
  }
  await syncOnlineEvent(supabase, env, token, eventId);
  return handleEventInvite(eventId, env);
}
