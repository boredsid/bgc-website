// Mirrors worker/src/event-place.ts.
interface Placed { is_online?: boolean | null; venue_name?: string | null; venue_area?: string | null }

/** "Zolives, Indiranagar", or "Online · Discord" for an online event. */
export function eventPlace(event: Placed): string {
  if (event.is_online) return event.venue_name ? `Online · ${event.venue_name}` : 'Online';
  return [event.venue_name, event.venue_area].filter(Boolean).join(', ');
}
