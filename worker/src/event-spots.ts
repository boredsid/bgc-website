import type { Env } from './index';
import { getSupabase } from './supabase';
import { jsonResponse } from './validation';
import { releaseExpiredPaymentHolds } from './payment-holds';
import { countOptionSeats } from './public-events';

export async function handleEventSpots(eventId: string, env: Env): Promise<Response> {
  if (!eventId) {
    return jsonResponse({ error: 'Missing event ID' }, 400);
  }

  const supabase = getSupabase(env);
  await releaseExpiredPaymentHolds(supabase);

  const [eventResult, regsResult] = await Promise.all([
    supabase
      .from('events')
      .select('capacity, custom_questions, externally_managed, external_registration_url')
      .eq('id', eventId)
      .single(),
    supabase
      .from('registrations')
      .select('seats, custom_answers')
      .eq('event_id', eventId)
      .neq('payment_status', 'cancelled'),
  ]);

  if (!eventResult.data) {
    return jsonResponse({ error: 'Event not found' }, 404);
  }
  if (eventResult.data.externally_managed) {
    return jsonResponse({
      error: 'Capacity is managed by the event partner.',
      code: 'external_registration',
      external_registration_url: eventResult.data.external_registration_url,
    }, 409);
  }

  const capacity = eventResult.data.capacity;
  const registrations = regsResult.data || [];

  const registered = registrations.reduce((sum, r) => sum + r.seats, 0);
  const remaining = Math.max(0, capacity - registered);

  const optionCounts = countOptionSeats(eventResult.data.custom_questions, registrations);

  return jsonResponse({ capacity, registered, remaining, option_counts: optionCounts });
}
