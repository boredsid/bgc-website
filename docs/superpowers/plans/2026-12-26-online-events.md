# Online events

**Date:** 2026-12-26
**Status:** Built and tested on the local branch `online-events` (2026-12-26). Not committed, migration 046 not applied, nothing deployed, Google setup (section 4) not done. Release order: migration 046, Worker, site and Admin, connect Google, private test event with real bookings (include an Outlook address), first public online event.
**Changed since draft 1:** people get the joining link through a Google Calendar invite from BGC. The private page per booking is gone.

## Goal

An admin can mark an event as online. The site, emails, bot, MCP and search listings then say so correctly. BGC's Google Calendar holds a matching event with the joining link, and its guest list always matches the confirmed bookings.

## What stays the same

Booking, payment, seat holds, capacity, custom questions, waitlist, cancellations, credits, finance, tournaments and photos do not depend on a venue. None of that logic changes, and prices run through the same pipeline.

---

## 1. Decisions

| # | Decision | Answer |
|---|---|---|
| D1 | Can one event be both in person and online? | No. Make two events |
| D2 | How do people get the link? | A Google Calendar invite from `hello@boardgamecompany.in`. Confirmed bookings are added, cancelled ones removed. Email is required for online events |
| D3 | Reminder email about 2 hours before? | Yes, online events only |
| D4 | Guild Path discounts and tag-alongs? | Apply as usual |
| D5 | Several seats per booking? | Yes, up to 10 as usual. Only the booker gives an email, so only the booker is invited. They pass the link to their group |

---

## 2. How the invite works

| When | What happens in Google Calendar |
|---|---|
| An online event is first saved, even as a draft | The calendar event is created with no guests, so nobody is emailed |
| A booking is confirmed (free, paid, or added by an admin) | The booker is added and Google sends the invite |
| A booking is still pending | Nothing. No invite until it is confirmed |
| A booking is fully cancelled | The guest is removed, and the event leaves their calendar |
| Some seats are cancelled, but not all | They stay invited |
| The email on a booking is corrected | The old address is removed and the new one invited |
| Time, link, platform or instructions change | Every guest's calendar updates and Google notifies them |
| A draft is deleted | The calendar event is deleted |

**What the invite contains:** event name, start and end (written out in IST too), "Online · Discord" as the location, the joining link, how-to-join notes, the event description, and how to cancel or get help. If there is no link yet, it says "The joining link will be added here before the event", and adding it later updates everyone. With no end time set, the event runs for 3 hours, matching the editor's default.

**Privacy settings on every invite:** guests can't see each other, can't edit the event and can't invite others.

### Keeping the guest list right

Bookings are confirmed and cancelled from many places: the public form, Razorpay, admin edits, refunds, late payments and several database functions. Adding a calendar call to each would eventually miss one. Instead:

1. A database trigger marks the event as "needs syncing" whenever one of its bookings or details changes.
2. The Worker compares confirmed bookings with the guest list and fixes the difference.
3. It tries straight after the request that caused the change. The existing 10-minute cron catches anything missed.

So an invite normally goes out within seconds, and within about 10 minutes at worst. If Google is down, bookings still work and the invites catch up.

Details that matter:

- One sync per event at a time, so two bookings together can't overwrite each other's guest.
- The calendar event's id is made from our event id, so a retry can't create a duplicate.
- We record which guests we added and only ever remove those. A host added by hand in Google Calendar stays.
- Guests' Yes / No / Maybe replies are preserved. A "No" does **not** cancel the booking, since that would give away a paid seat on a stray tap.
- Two bookings under one email count as one guest, removed only when both are cancelled.

### Limits to know about

- **Not everyone sees it on their calendar automatically.** Google adds it directly unless the guest accepts invites only from known senders. Those people get the invite by email and tap Yes. Guests without Google Calendar also get it by email.
- **200 guests per event** is Google's limit. The editor caps online events at 200 seats.
- **Removing someone doesn't make them forget the link.** The invite leaves their calendar, but they may have the email. If it matters, change the link and everyone still booked gets the new one.
- **Google's removal email is misleading.** It says "This event has been canceled", which reads as if the whole event is off, and it still shows the joining link. BGC sends no email of its own today when a booking is fully cancelled for store credit. For online events we send one: "Your booking is cancelled. The event is still on."
- **Guests without Google Calendar see the time in UTC** in Google's email. The invite text therefore states the time in IST.

---

## 3. Step 0: invite test (passed 2026-12-26)

Run from `hello@`'s calendar with a real event, a Gmail address (guest A) and its `+test` alias (guest B). Google treated B as a guest without Google Calendar.

| Step | Guest A | Guest B |
|---|---|---|
| Create the event with no guests | No email | No email |
| Add A | Invite, about 2 seconds later, and on their calendar | – |
| Add B | **No email** | Invite |
| Change the joining link | One update, calendar updated | One update |
| Remove A | "Canceled event" email, gone from calendar | **No email** |
| Add A again | New invite, back on calendar | **No email** |

Adding or removing one person emails only that person, so the Google Calendar approach goes ahead. Guests could not see each other.

**Not tested:** Outlook, and a Gmail account set to known senders only. Google documents the second: the invite arrives by email and joins the calendar once they respond. The test also went through a calendar connector rather than our own code, so the private test event in section 7 repeats it.

---

## 4. Google setup

Needed for the live feature, because the website has to send invites by itself. Needs you, once, about 10 minutes, signed in as `hello@`:

1. Create a Google Cloud project under the BGC Workspace and turn on the Calendar API.
2. Set the sign-in screen to **Internal**. This avoids Google's app review and the 7-day sign-in expiry that applies to apps in testing.
3. Create a client ID and secret, and save them as Worker secrets.
4. Press **Connect Google Calendar** in Admin and approve.

The connection can only manage events on calendars `hello@` owns. It can't read mail or Drive. The sign-in is stored encrypted, the same way as Instagram's, and only `hello@` is accepted. The daily cron checks it, because Google drops sign-ins unused for six months.

Turn off RSVP notifications in `hello@`'s calendar settings, or every reply lands in that inbox.

---

## 5. Data (migration `046_online_events.sql`)

- `events.is_online boolean not null default false`. Existing events need no backfill.
- `event_online_details`: event, `join_url`, `instructions`, calendar event id, and sync state (needed at, last synced, last error, lock).
- `event_calendar_guests`: event and email, for guests we added.
- `google_calendar_connection`: one row with the encrypted sign-in and its status.
- `registrations.join_reminder_sent_at`, so nobody gets two reminders.
- Triggers on `registrations` and `events` that mark an online event as needing a sync, and a function that takes the per-event lock.
- `analytics.events` gains `is_online`, as the last column. Links and guest emails stay out of analytics.

The three new tables are Worker-only: RLS on with no policies, `grant all` to `authenticated, service_role`, `revoke all` from `anon`.

**The joining link can't go in `events`.** The site reads published events straight from Supabase with the public key, so every column there is readable by anyone, including the description and bot notes. The editor warns if a link is pasted into those.

**`venue_name` holds the platform for online events** ("Discord") and `venue_area` is empty. Most admin and email spots already show the name alone, so they keep working.

---

## 6. Changes by area

### Worker

| File | Change |
|---|---|
| `google-calendar/` (new) | Connect and renew the sign-in, build the event, sync guests |
| `index.ts` | Connect callback, sync after changes, sync and reminders in the 10-minute cron, connection check in the daily one |
| `admin/events.ts` | Save `is_online`, `join_url`, `join_instructions`. Links must start with `https://`. Online events hold at most 200 seats. Return the details from the single-event read only |
| `admin/register-manual.ts`, `admin/registrations.ts` | Require an email for online events, including free host seats, and refuse to clear one. The public form and MCP already require it |
| `email-templates.ts` | "Online · Discord" instead of a venue, times marked IST. Confirmed: "Look for a calendar invite from hello@boardgamecompany.in. It has your joining link." Pending: "Your invite arrives once your payment is confirmed." New "Your booking is cancelled" email for fully cancelled online bookings |
| `register.ts` (2 places), `payment-holds.ts`, `admin/payments.ts`, `admin/register-manual.ts`, `waitlist.ts`, `partial-cancel.ts` | Each copies event fields into its email by hand. Replace the seven copies with one shared helper |
| `online-reminders.ts` (new) | Reminder with the joining link itself, so it also covers a missed invite. Goes to confirmed bookings from 2 hours before the start, including people who book within that window. Waits if there is no link |
| `public-events.ts`, `mcp/`, `instagram/knowledge.ts` | Say "Online, on Discord" and that the link comes by calendar invite. None of them ever receive the link |
| `admin/analytics/context.ts` | Describe `is_online`; leave platforms out of venue lists and the "by area" example |
| `admin/summary.ts` | Home → Needs you: Google Calendar is disconnected, invites are failing, or an online event starts within 48 hours with bookings but no link |

### Public site

| File | Change |
|---|---|
| `lib/event-place.ts` (new) | One function for "Online · Discord" or "Zolives, Indiranagar". Without it, online events would read "Discord, null" |
| `EventList.tsx`, `UpcomingEventBanner.tsx`, `RegistrationForm.tsx` (3 places), `agent-markdown.ts` | Use it. Cards also get an "Online" pill |
| `RegistrationForm.tsx` | By the email box: "We'll send your calendar invite here." On success: look for the invite, and check spam |
| `calendar.astro` | Search listing data says online, with a virtual location instead of a Bangalore address |
| `terms.astro`, `privacy.astro` | Keep your link private; you need your own device and connection. Google Calendar receives your email for online events |

### Admin

| Screen | Change |
|---|---|
| Event editor | "Online event" switch above the venue. When on, Venue and Area become **Where online** (suggests Discord, Board Game Arena, Google Meet, Zoom), **Joining link** and **How to join**. Turning it on clears "Price includes", which usually names a café cover charge |
| Saving a change that notifies guests | Confirmation first: "24 people will get an updated invite." |
| New event | Always starts in person. "Copy event" keeps the online setting but not the old link |
| Event page | "Online" chip and a card with the link, how many are invited, how many said yes, when it last synced, and **Sync now** |
| Adding or editing a booking | Email becomes required for online events, with the reason shown |
| Settings | Connect, reconnect or disconnect Google Calendar |

**Switching an event that already has bookings**

- *In person to online:* allowed. A confirmation says how many people will be invited, and lists anyone with no email so they can be fixed first.
- *Online to in person:* blocked. Removing the calendar event would tell everyone the event is cancelled. Make a new event instead.

Publishing without a link is allowed, with a note. Partner-managed online events get no calendar invite, because we don't hold their bookings.

---

## 7. Build order

0. **Invite test** (section 3). Done.
1. **Migration and Worker basics:** columns, tables, triggers, saving, `public-events`.
2. **Calendar:** connect, create, sync, cron.
3. **Admin:** editor, event card, email rule, settings, Needs you.
4. **Public site:** place label, pill, form wording, search data.
5. **Emails:** shared helper, invite wording, reminder.
6. **Bot, MCP, Ask AI,** legal pages and `AGENTS.md`.

**Release order:** migration 046 → Worker → site and Admin → connect Google Calendar → one private test event with real bookings, including an Outlook address → first public online event.

## 8. Checks

- **Guest list:** free, Razorpay, MCP, admin-added and late-confirmed bookings are each invited. Full cancellation removes; partial cancellation doesn't. Changing an email swaps the guest.
- **Overlap:** two bookings confirmed together both end up invited. A failed Google call is retried with no duplicate event or guest.
- **Outage:** with Google disconnected, booking and payment still work, Needs you shows it, and reconnecting invites everyone who was missed.
- **Privacy:** guests can't see each other. The public key can't read the new tables. The link appears in no public endpoint, MCP reply, bot fact or analytics view.
- **Reminder:** sent once, only to confirmed bookings, including late bookers.
- **In-person events:** existing tests pass, no calendar event is created, and cards, emails and bot text match today's.
- **Phone:** editor and booking form at 375 px.

## 9. Not included

- Hybrid events.
- Creating Meet, Zoom or Discord rooms automatically. An admin pastes the link. Google can add a Meet link to the invite for us, so that one is an easy later addition.
- Calendar invites for in-person events. The same code could do it later.
- Collecting emails for the other people in a group booking.
- Bookings from outside India. The form needs a 10-digit Indian mobile number.

## Sources

- [Inviting guests and how invites reach their calendars](https://developers.google.com/workspace/calendar/api/concepts/inviting-attendees-to-events)
- [200-guest limit](https://support.google.com/calendar/answer/37161?hl=en)
- [Event fields: guest privacy, custom ids](https://developers.google.com/workspace/calendar/api/v3/reference/events)
- [When Google sign-ins expire](https://developers.google.com/identity/protocols/oauth2)
