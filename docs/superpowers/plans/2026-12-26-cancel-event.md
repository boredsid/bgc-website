# Cancel event

**Date:** 2026-12-26
**Status:** Plan only. Nothing built. Waiting for answers to section 2.

## Goal

A full admin can call off an event in one step. Every booking is cancelled, everyone gets their value back and is told, and nobody can book or pay for the event afterwards.

Today an admin has to unpublish the event and cancel each booking by hand. For an in-person event, a booking cancelled for credit sends no email, so people have to be told separately.

## What the data and policy say

- Past events had up to 92 active bookings each.
- Of 392 paid bookings on past events, 388 were paid by manual UPI and 4 through Razorpay. Manual UPI money can't be refunded by the system; someone has to send it.
- 47 of 730 past bookings have no email address, so email alone won't reach everyone.
- The [refund policy](../../../src/pages/refund-policy.astro) and [terms](../../../src/pages/terms.astro) say that when BGC cancels an event, **the attendee chooses** between 100% store credit and a full refund, including the payment fee. An admin must not pick for them.

---

## 1. How it works

### For the admin

1. Open an event and tap **Cancel event**. It is offered to full admins only, until the event ends.
2. A confirmation shows what will happen, for example: "32 bookings (41 seats) will be cancelled. ₹14,200 goes back as store credit. 30 people will be emailed. 2 have no email." It also mentions an attached tournament, a calendar invite, or an event that has already started.
3. Add an optional note for attendees ("The venue has flooded") and confirm. It can't be undone.
4. The event shows a red **Cancelled** label and a list of everyone affected, with:
   - what they got back
   - whether their email was sent
   - a WhatsApp button with the message filled in, for people with no email or a failed one
   - **Refund instead**, for people who want money rather than credit

### For attendees

- Everyone gets full store credit at once, plus one email: the event is off, the note, the credit added, and "Prefer your money back? Message us on WhatsApp", with the message filled in.
- Free bookings and host seats get the same email without the money part.
- Guild tag-along seats, giveaway uses and REPLAY pass claims are returned.
- Unpaid checkouts are released and their payment links cancelled.

### Refund instead

Takes back the credit from the cash part of the booking, then refunds it. Any BGC credit they originally spent stays as credit.

| Paid by | What happens |
|---|---|
| Razorpay | Refunded automatically, including the payment fee |
| Manual UPI or cash | The admin sends the money, then records the account, method and date. Finance logs the refund |

If they have already spent some of the credit, only what is left can be refunded, and the screen says so.

---

## 2. Decisions

| # | Question | Recommendation |
|---|---|---|
| D1 | What do people get first? | Store credit at once, with a refund if they ask. This keeps the policy's choice and needs no bulk refunds |
| D2 | What does the public see? | The event leaves the calendar. Its old booking link says "This event has been cancelled" instead of "Event Not Found" |
| D3 | Can a cancelled event be brought back? | No. People have been told and refunded, so make a new event |
| D4 | Email people on the waitlist? | Not in this version. They leave the follow-up lists, and the result screen shows how many there were |

Not included: a self-service refund page, refunding everyone in one tap, and rescheduling.

---

## 3. Build

### Migration `047_cancel_event.sql`

- **`events`:** add `cancelled_at`, `cancelled_by`, `cancellation_note`, and a check that a cancelled event can't be published. Every public page, the MCP server and the Instagram bot already read published events only, so this check hides it everywhere.
- **`registrations`:** add `event_cancelled_email_sent_at`. Allow `event_cancelled` as a `cancellation_reason`.
- **`cancel_event(event, note, admin)`:** does all the database work in one transaction, so it either fully happens or doesn't happen at all. It locks the event, marks it cancelled and unpublished, releases pending bookings through `release_unpaid_hold`, then cancels confirmed bookings and returns credit, tag-alongs, promo uses and REPLAY claims. It also sets unfinished tournaments to `cancelled`. Running it twice changes nothing.
- **Trigger on `registrations`:** refuses a new or revived booking on a cancelled event. This covers the site, manual bookings, MCP and reversed cancellations.
- **`confirm_razorpay_payment`:** a payment arriving for a cancelled event is kept for review with the reason `event_cancelled`. It must check this *before* the trigger can fire, or the payment would fail to save.
- **`admin_force_confirm_late_payment`:** refuses with a plain message if the event is cancelled.
- **`swap_cancellation_credit(registration, admin)`:** takes back the unspent cash part of the credit, under a lock, so it can't be spent while the refund is going out.
- **`online_event_changed`:** a change to `cancelled_at` also triggers a calendar sync.
- **`analytics.events`:** add `is_cancelled`.

### Bug to fix in the same migration

`confirm_razorpay_payment` tests `cancellation_reason <> 'payment_expired'`. An admin cancelling a confirmed booking leaves that reason empty, and in SQL the test is then not true. So a repeated or late payment message could confirm the cancelled booking again when no credits or perks were used. Use `is distinct from`, and set the reason to `admin` in `cancelRegistrationCore`. Found by reading the code, not reproduced yet: write the failing test first. The Guild branch has the same test and needs the same fix.

### Worker

- `worker/src/admin/cancel-event.ts`, full admins only:
  - `GET /api/admin/events/:id/cancel-preview`
  - `POST /api/admin/events/:id/cancel`
  - `GET /api/admin/events/:id/cancellation`
  - `POST /api/admin/registrations/:id/refund-instead`
- **After cancelling:** cancel open Razorpay links and send the emails in the background. The 10-minute cron finishes anything missed. Each email uses a fixed Resend idempotency key per booking, so a retry can't send it twice.
- **Refunds:** send Razorpay's `X-Refund-Idempotency` header, so a timeout followed by a retry can't refund twice. If Razorpay clearly refuses, return the credit. If the result is unknown, keep the credit held and let the admin retry.
- **One refund email:** use `skipEmail` or the existing refund email, never both.
- **Online events:** `sync.ts` treats a cancelled event like a removed one and deletes the calendar event, so Google tells each guest once. This path doesn't send the "your booking is cancelled" email that says only their invite was removed, which would be wrong here. `online-reminders.ts` skips cancelled events.
- **`event-clash.ts`:** ignore cancelled events.
- **`event-spots.ts`:** return `cancelled: true` for the old booking link.
- **`events.ts`:** refuse edits that republish a cancelled event. Replace the misleading delete message with "People have booked this event, so it's kept for your records. Use Cancel event instead."
- **`summary.ts`:** cancelled events and their leads leave the upcoming, drafts and follow-up lists.

### Admin

- `CancelEventDialog.tsx`, opened from the event page and the event editor.
- A cancelled view on the event page with the list from section 1. Publish, add booking and copy link are hidden.
- A **Cancelled** label and filter on the events list, and the label on past events.
- Late payments for a cancelled event offer **Refund** only, not "Squeeze in". That button is in `RazorpayDetailsCard.tsx`, `SeatLatePayerSheet.tsx` and `Finance.tsx`.
- Add the Ask AI context for `is_cancelled`, so cancelled events aren't counted as events held.

### Site

- `RegistrationForm.tsx`: the cancelled message from D2.

---

## 4. Tests

- **Same money both ways:** `cancel_event` and `computeRegistrationRefundSummary` give the same credit for the same bookings: paid, part credit, free, host, promo, REPLAY pass, partly cancelled and partly refunded.
- **All or nothing:** an error on one booking leaves every booking and the event unchanged.
- **Repeats:** cancelling twice gives no second credit and no second email.
- **Races:** booking or paying during a cancellation never leaves a confirmed booking on a cancelled event, and a late payment is saved for review.
- **Refund instead:** Razorpay, manual, credit partly spent, Razorpay refusal, and a timeout followed by a retry.
- **Access:** guest admins are refused.
- **Online:** one Google cancellation, no reminder, no wrong email.
- **On a phone:** the dialog and cancelled view at 375 px wide.

## 5. Release

1. Apply migration 047.
2. Deploy the Worker.
3. Push the site and Admin.
4. Try it on a private test event with a free booking, a small Razorpay booking and a manual UPI booking. Refund the last two through **Refund instead**.
5. Repeat with a private online event once Google Calendar is connected.
6. Update `AGENTS.md`: migration, endpoints, and the rule that a cancelled event can't be published or booked.
