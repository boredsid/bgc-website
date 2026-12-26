// Where an event is, as one line of text. An online event keeps its platform
// ("Discord") in venue_name and has no area.

export interface EventPlace {
  is_online?: boolean | null;
  venue_name: string | null;
  venue_area?: string | null;
}

export function eventPlace(event: EventPlace, separator = ', '): string {
  if (event.is_online) return event.venue_name ? `Online · ${event.venue_name}` : 'Online';
  return [event.venue_name, event.venue_area].filter(Boolean).join(separator);
}

/** The event as the email templates need it. Select all of these columns before calling. */
export function emailEvent(event: {
  name: string;
  date: string;
  end_date?: string | null;
  is_all_day?: boolean | null;
  is_online?: boolean | null;
  venue_name: string | null;
  venue_area?: string | null;
  price_includes?: string | null;
}) {
  return {
    name: event.name,
    date: event.date,
    end_date: event.end_date ?? null,
    is_all_day: !!event.is_all_day,
    is_online: !!event.is_online,
    venue_name: event.venue_name ?? '',
    venue_area: event.venue_area ?? null,
    price_includes: event.price_includes ?? null,
  };
}
