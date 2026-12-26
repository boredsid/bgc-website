import { sendJoinReminderEmail } from './email';
import type { Env } from './index';
import { getSupabase } from './supabase';

// "Here's your joining link", about two hours before an online event. It carries
// the link itself, so it also covers anyone whose calendar invite went missing.

const MINUTE_MS = 60_000;
const HOUR_MS = 60 * MINUTE_MS;
const IST_MS = 5.5 * HOUR_MS;
const LEAD_MS = 2 * HOUR_MS;
/** Still useful to someone who booked at the last minute. */
const GRACE_MS = 30 * MINUTE_MS;
/** The cron runs every 10 minutes, so a full event of 200 is done with time to spare. */
const MAX_EMAILS_PER_RUN = 25;

interface DueEvent {
  id: string;
  name: string;
  date: string;
  end_date: string | null;
  is_all_day: boolean;
  venue_name: string | null;
}

interface Booking { id: string; name: string; email: string; seats: number }

/** An all-day event has no start time, so its reminder goes out from 8 AM to noon that day. */
export function isReminderDue(event: { date: string; is_all_day: boolean }, now: number): boolean {
  const start = Date.parse(event.date);
  if (event.is_all_day) {
    const midnight = Math.floor((start + IST_MS) / (24 * HOUR_MS)) * 24 * HOUR_MS - IST_MS;
    return now >= midnight + 8 * HOUR_MS && now < midnight + 12 * HOUR_MS;
  }
  return now >= start - LEAD_MS && now < start + GRACE_MS;
}

export async function sendDueReminders(env: Env, now = Date.now()): Promise<number> {
  const supabase = getSupabase(env);
  const { data: events, error } = await supabase
    .from('events')
    .select('id, name, date, end_date, is_all_day, venue_name')
    .eq('is_online', true)
    .eq('externally_managed', false)
    .lte('date', new Date(now + LEAD_MS).toISOString())
    .gte('ends_at', new Date(now).toISOString());
  if (error) throw new Error(`find online events: ${error.message}`);

  let sent = 0;
  for (const event of ((events ?? []) as DueEvent[]).filter((e) => isReminderDue(e, now))) {
    if (sent >= MAX_EMAILS_PER_RUN) break;
    const { data: details, error: detailsError } = await supabase
      .from('event_online_details').select('join_url, instructions').eq('event_id', event.id).maybeSingle();
    if (detailsError) throw new Error(`load joining link: ${detailsError.message}`);
    // No link yet: wait for it. Home → Needs you is already asking for one.
    if (!details?.join_url) continue;

    const { data: bookings, error: bookingsError } = await supabase
      .from('registrations')
      .select('id, name, email, seats')
      .eq('event_id', event.id)
      .eq('payment_status', 'confirmed')
      .is('join_reminder_sent_at', null)
      .not('email', 'is', null)
      .order('created_at', { ascending: true });
    if (bookingsError) throw new Error(`load bookings: ${bookingsError.message}`);

    // Two bookings under one address get one email.
    const byEmail = new Map<string, Booking[]>();
    for (const booking of (bookings ?? []) as Booking[]) {
      const key = booking.email.trim().toLowerCase();
      if (key) byEmail.set(key, [...(byEmail.get(key) ?? []), booking]);
    }

    for (const [email, group] of [...byEmail].slice(0, MAX_EMAILS_PER_RUN - sent)) {
      const ids = group.map((b) => b.id);
      // Marked before sending, so two overlapping runs can't both send it.
      const { data: claimed, error: claimError } = await supabase
        .from('registrations')
        .update({ join_reminder_sent_at: new Date(now).toISOString() })
        .in('id', ids)
        .is('join_reminder_sent_at', null)
        .select('id');
      if (claimError) throw new Error(`mark reminder: ${claimError.message}`);
      if (!claimed?.length) continue;

      const ok = await sendJoinReminderEmail({
        to: email,
        name: group[0].name,
        event,
        join_url: details.join_url,
        instructions: details.instructions,
        seats: group.reduce((sum, b) => sum + b.seats, 0),
      }, env);
      if (ok) sent += 1;
      else await supabase.from('registrations').update({ join_reminder_sent_at: null }).in('id', ids);
    }
  }
  if (sent) console.log(`[online-reminders] sent=${sent}`);
  return sent;
}
