/** Where to send someone once they're booked. The worker sends it with a confirmed booking. */
export interface BookingGroup {
  url: string;
  /** True for the event's own group, false for the BGC one. */
  for_event: boolean;
}

/** For when the worker didn't send one, e.g. the booking isn't confirmed yet. */
export const BGC_GROUP: BookingGroup = { url: 'https://chat.whatsapp.com/GL1h4jipksfCW4vm7OtZjp', for_event: false };
