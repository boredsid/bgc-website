import type { SupabaseClient } from '@supabase/supabase-js';
import { sendOnlineCancelledEmail } from '../email';
import type { Env } from '../index';
import { getSupabase } from '../supabase';
import {
  deleteEvent, getEvent, insertEvent, patchEvent,
  type Attendee, type CalendarEvent, type FailureKind, type Result,
} from './api';
import { CALENDAR_ACCOUNT, getAccessToken, googleClient, markNeedsReconnect } from './connection';
import { calendarEventId, inviteBody, inviteHash, type OnlineEvent } from './invite';

// Makes each online event's calendar invite match its confirmed bookings.
//
// Database triggers mark an event whenever a booking or detail changes
// (migration 046). This works out the difference and fixes it, so running it
// twice, late, or after a crash always ends in the same place.

const MAX_ROUNDS = 3;
/** Addresses tried one by one after Google refuses a batch, per run. */
const MAX_SINGLE_TRIES = 10;

interface Details {
  join_url: string | null;
  instructions: string | null;
  calendar_event_id: string | null;
  content_hash: string | null;
  /** The invite an admin chose to save without emailing (see quiet.ts). */
  quiet_hash: string | null;
}

interface Guest { email: string; invited_at: string | null; last_error: string | null }

interface Booking { name: string; email: string | null; payment_status: string; credited_amount_inr: number | null }

/** Carries what the caller should do about a failed call to Google. */
class GoogleError extends Error {
  constructor(readonly kind: FailureKind, message: string) { super(message); }
}

function must<T>(res: Result<T>): T {
  if (!res.ok) throw new GoogleError(res.kind, res.message);
  return res.data;
}

const clean = (email: string | null | undefined) => (email ?? '').trim().toLowerCase();

async function rows<T>(query: PromiseLike<{ data: unknown; error: { message: string } | null }>, what: string): Promise<T> {
  const { data, error } = await query;
  if (error) throw new Error(`${what}: ${error.message}`);
  return data as T;
}

/** Google refuses nulls in a brand-new event; in a change, they clear a field. */
const withoutNulls = (body: object) => JSON.parse(JSON.stringify(body, (_key, value) => (value === null ? undefined : value)));

async function removeCalendarEvent(supabase: SupabaseClient, token: string, eventId: string, eventExists: boolean): Promise<void> {
  const res = await deleteEvent(token, calendarEventId(eventId));
  if (!res.ok && res.kind !== 'not_found') must(res);
  if (eventExists) {
    await rows(supabase.from('event_calendar_guests').delete().eq('event_id', eventId), 'clear guests');
    await rows(supabase.from('event_online_details').update({ calendar_event_id: null, content_hash: null }).eq('event_id', eventId), 'clear calendar event');
  } else {
    await rows(supabase.from('event_online_details').delete().eq('event_id', eventId), 'clear online details');
  }
}

/** One pass. Returns a note for Admin if some guests couldn't be invited. */
async function reconcile(supabase: SupabaseClient, env: Env, token: string, eventId: string): Promise<string | null> {
  const event = await rows<OnlineEvent | null>(
    supabase.from('events')
      .select('id, name, description, date, end_date, ends_at, is_all_day, is_online, venue_name, externally_managed')
      .eq('id', eventId).maybeSingle(),
    'load event',
  );
  const details = await rows<Details | null>(
    supabase.from('event_online_details')
      .select('join_url, instructions, calendar_event_id, content_hash, quiet_hash')
      .eq('event_id', eventId).maybeSingle(),
    'load online details',
  );
  if (!details) return null;

  // Partner-run events have their own bookings, so there is nobody to invite.
  if (!event || !event.is_online || event.externally_managed) {
    if (details.calendar_event_id || !event) await removeCalendarEvent(supabase, token, eventId, Boolean(event));
    return null;
  }
  // Over: tidying up now would only send people confusing emails.
  if (Date.parse(event.ends_at) < Date.now()) return null;

  const bookings = await rows<Booking[]>(
    supabase.from('registrations')
      .select('name, email, payment_status, credited_amount_inr')
      .eq('event_id', eventId).in('payment_status', ['confirmed', 'cancelled']),
    'load bookings',
  );
  const guests = await rows<Guest[]>(
    supabase.from('event_calendar_guests').select('email, invited_at, last_error').eq('event_id', eventId),
    'load guests',
  );
  const wanted = new Set(
    bookings.filter((b) => b.payment_status === 'confirmed').map((b) => clean(b.email))
      .filter((email) => email && email !== CALENDAR_ACCOUNT),
  );

  const calendarId = calendarEventId(eventId);
  const body = inviteBody(event, details);
  const hash = await inviteHash(body);

  const found = await getEvent(token, calendarId);
  if (!found.ok && found.kind !== 'not_found') must(found);
  let current: CalendarEvent | null = found.ok ? found.data : null;
  // Deleted by hand in Google Calendar: bring it back and invite everyone again.
  const revive = current?.status === 'cancelled';
  const startOver = !current || revive;

  const present = new Set((startOver ? [] : current!.attendees ?? []).map((a) => clean(a.email)));
  const known = new Map(guests.map((g) => [g.email, g]));
  const add = [...wanted].filter((email) => {
    if (present.has(email)) return false;
    const guest = known.get(email);
    if (guest?.last_error) return false;
    // Invited before but missing now means someone took them off by hand.
    return startOver || !guest?.invited_at;
  });
  const remove = new Set(guests.map((g) => g.email).filter((email) => !wanted.has(email)));
  const quiet = !startOver && details.content_hash !== hash && details.quiet_hash === hash;
  const contentChanged = startOver || (details.content_hash !== hash && !quiet);

  // Noted before Google is told, so a crash in between can't leave a guest we
  // don't recognise as ours. Someone already there was added by hand: not ours.
  if (add.length) {
    await rows(
      supabase.from('event_calendar_guests').upsert(
        add.map((email) => ({ event_id: eventId, email })),
        { onConflict: 'event_id,email', ignoreDuplicates: true },
      ),
      'note guests',
    );
  }

  const markInvited = (emails: string[]) => (emails.length
    ? rows(
      supabase.from('event_calendar_guests').update({ invited_at: new Date().toISOString(), last_error: null })
        .eq('event_id', eventId).in('email', emails),
      'mark invited',
    )
    : null);
  // A guest list is replaced whole, so everyone staying goes back exactly as
  // Google had them, with their Yes or No.
  const attendeesWith = (extra: string[]): Attendee[] => [
    ...(current?.attendees ?? []).filter((a) => !remove.has(clean(a.email)) && !extra.includes(clean(a.email))),
    ...extra.map((email) => ({ email })),
  ];
  const write = (emails: string[], withContent: boolean): Promise<Result<CalendarEvent>> => (current
    ? patchEvent(token, calendarId, {
      ...(withContent ? body : {}),
      ...(current.status === 'cancelled' ? { status: 'confirmed' } : {}),
      attendees: attendeesWith(emails),
    }, current.etag)
    : insertEvent(token, { ...withoutNulls(body), id: calendarId, attendees: emails.map((email) => ({ email })) }));

  // On its own, so anyone joining or leaving in the same pass is still emailed.
  if (quiet) current = must(await patchEvent(token, calendarId, body, current!.etag, false));

  let note: string | null = null;
  const removing = [...remove].some((email) => present.has(email));
  if (contentChanged || add.length || removing) {
    let res = await write(add, contentChanged);
    if (!res.ok && res.kind === 'refused' && add.length) {
      // Usually one mistyped address. Save the rest first, then find which.
      if (contentChanged || removing) current = must(await write([], contentChanged));
      const tries = add.slice(0, MAX_SINGLE_TRIES);
      for (const email of tries) {
        res = await write([email], false);
        if (res.ok) {
          current = res.data;
          await markInvited([email]);
        } else if (res.kind === 'refused') {
          await rows(
            supabase.from('event_calendar_guests').update({ last_error: 'Google did not accept this email address' })
              .eq('event_id', eventId).eq('email', email),
            'mark refused guest',
          );
        } else {
          must(res);
        }
      }
      if (add.length > tries.length) throw new Error('Still inviting people. The rest follow in a few minutes.');
    } else {
      must(res);
      await markInvited(add);
    }
  }

  await rows(
    supabase.from('event_online_details').update({ calendar_event_id: calendarId, content_hash: hash }).eq('event_id', eventId),
    'save calendar event',
  );
  // Used up, unless another quiet save has replaced it meanwhile.
  if (details.quiet_hash) {
    await rows(
      supabase.from('event_online_details').update({ quiet_hash: null }).eq('event_id', eventId).eq('quiet_hash', hash),
      'clear quiet save',
    );
  }

  if (remove.size) {
    await rows(supabase.from('event_calendar_guests').delete().eq('event_id', eventId).in('email', [...remove]), 'remove guests');
    // Google's own email reads as if the whole event is off, so explain.
    for (const email of [...remove].filter((e) => present.has(e))) {
      const booking = bookings.find((b) => b.payment_status === 'cancelled' && clean(b.email) === email);
      if (!booking) continue; // Their address was corrected; the booking stands.
      await sendOnlineCancelledEmail({ to: email, name: booking.name, event, credit_inr: booking.credited_amount_inr ?? 0 }, env)
        .catch((err) => console.error('[google-calendar] cancellation email failed', err));
    }
  }

  const refused = await rows<Guest[]>(
    supabase.from('event_calendar_guests').select('email, invited_at, last_error').eq('event_id', eventId),
    'load guests',
  );
  const bad = refused.filter((g) => g.last_error).length;
  if (bad) note = bad === 1 ? 'Google did not accept 1 email address.' : `Google did not accept ${bad} email addresses.`;
  return note;
}

const FAILURE_NOTES: Record<FailureKind, string> = {
  sign_in: 'Google Calendar needs connecting again.',
  not_found: 'The calendar event has gone missing. Trying again soon.',
  changed: 'The invite was being changed at the same time. Trying again soon.',
  refused: 'Google did not accept the invite. Check the event\'s dates and details.',
  failed: 'Google Calendar is not responding. Trying again soon.',
};

/** Returns false once the Google sign-in has stopped working, so the caller can give up. */
export async function syncOnlineEvent(supabase: SupabaseClient, env: Env, token: string, eventId: string): Promise<boolean> {
  for (let round = 0; round < MAX_ROUNDS; round++) {
    const claim = await rows<{ token: string; version: number } | null>(
      supabase.rpc('online_event_claim_sync', { p_event_id: eventId }),
      'claim sync',
    );
    if (!claim) return true;

    let ok = false;
    let note: string | null;
    let kind: FailureKind | null = null;
    try {
      note = await reconcile(supabase, env, token, eventId);
      ok = true;
    } catch (err) {
      kind = err instanceof GoogleError ? err.kind : null;
      note = kind ? FAILURE_NOTES[kind] : err instanceof Error && err.message.startsWith('Still inviting')
        ? err.message
        : 'Something went wrong while updating the invite. Trying again soon.';
      console.error(`[google-calendar] sync failed for event ${eventId}:`, err instanceof Error ? err.message : err);
    }

    const again = await rows<boolean>(
      supabase.rpc('online_event_finish_sync', {
        p_event_id: eventId, p_token: claim.token, p_version: claim.version, p_ok: ok, p_error: note,
      }),
      'finish sync',
    );
    if (kind === 'sign_in') {
      await markNeedsReconnect(supabase, env, 'Google no longer accepts the sign-in.');
      return false;
    }
    // A guest answering mid-change is normal; have another go straight away.
    if (!again && kind !== 'changed') return true;
  }
  return true;
}

/** Brings waiting invites up to date. One quick query when there is nothing to do. */
export async function syncWaitingEvents(env: Env, limit = 5): Promise<void> {
  if (!googleClient(env)) return;
  const supabase = getSupabase(env);
  const waiting = await rows<Array<{ event_id: string }>>(
    supabase.from('event_online_details').select('event_id').eq('needs_sync', true)
      .order('last_attempt_at', { ascending: true, nullsFirst: true }).limit(limit),
    'find waiting events',
  );
  if (!waiting.length) return;
  const token = await getAccessToken(supabase, env);
  if (!token) return;
  for (const { event_id } of waiting) {
    if (!(await syncOnlineEvent(supabase, env, token, event_id))) return;
  }
}

/** Requests after which a booking or event may have changed. */
export function mayChangeBookings(method: string, path: string): boolean {
  if (path.startsWith('/api/payments/')) return path !== '/api/payments/config';
  if (method === 'GET' || method === 'HEAD') return false;
  return path === '/api/register' || path === '/mcp' || path === '/api/webhooks/razorpay'
    || /^\/api\/admin\/(events|registrations|cancel-registration|payments)(\/|$)/.test(path);
}
