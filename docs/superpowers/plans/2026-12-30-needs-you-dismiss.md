# Needs you: new callouts and dismiss

**Date:** 2026-12-30
**Status:** Live since 30 December 2026, following every recommendation in section 2. Checked live with a test enquiry: shown, dismissed, put back, marked as junk. A failed refund hasn't been seen for real yet.
**Mocks:** [Needs you: new callouts and dismiss](https://claude.ai/artifact/XXhn4seVZDY64Hp5JvPhBf) (the first phone screen is clickable; names are invented)

## Goal

Needs you also shows new corporate enquiries, failed refunds and new Guild memberships. Any callout can be dismissed, so nothing sits there forever.

## What the data says

Checked on 30 December 2026:

- No corporate enquiries yet, and no refund has ever failed (1 has gone through). Both callouts will stay empty until something happens, so they must be tested with made-up data.
- 1 paid membership in the last 30 days, so that callout will be quiet too.
- The only callout showing today is 5 drop-offs.
- When a refund fails, admins get an email but **the customer is told nothing**. They were already emailed that the refund was on its way.
- Home says "All clear" even when the list failed to load. More callouts means more that can fail, so this is fixed here.

---

## 1. How it works

### New callouts

| Callout | Shows when | Says | Buttons | Goes away when |
|---|---|---|---|---|
| **Failed refund** (Money, orange) | Razorpay reports a refund as failed | "Karthik's ₹900 refund didn't go through. For Sunday Strategy. The money is back with BGC, and Karthik hasn't been emailed." | **Refund again**, **Message Karthik** (WhatsApp, filled in) | A newer refund on that payment covers the amount |
| **Corporate enquiry** (Events, orange) | An enquiry is still at the "New" stage. One row each | "Peepal Labs wants an event for 45 people. February 2027 · At their office · ₹1 – 2 lakh" | **Open enquiry** | Its stage is changed |
| **New membership** (People, white) | Someone bought or renewed in the last 14 days | "Ishaan joined the Guild. Adventurer until 31 Mar 2027" | **Say hello on WhatsApp** | 14 days pass |

- Two or more memberships fold into one row that opens, like drop-offs do now. Renewals say "Renewed".
- Memberships an admin recorded by hand, community host perks and old imported memberships are left out. You already know about those.
- **Refund again** starts on the amount that failed, not the whole payment. Today the refund sheet always starts on "All of it", so retrying a ₹450 part-refund could send ₹900.
- If the failed refund belongs to a late payment that is still held, there is one row, not two. The late payment row says its refund failed.

Order: late payments, failed refunds, chargebacks, online events, enquiries, Instagram, waitlist, memberships, drop-offs.

### Dismiss

1. Every callout has an **×**. One tap removes it for all admins.
2. "Dismissed for everyone" appears above the tab bar for 8 seconds, with **Undo**.
3. Money callouts ask first, because dismissing one could leave someone out of pocket: "Karthik is still owed ₹900. Dismiss this if you've paid Karthik another way." The choices are **Keep it here** and **Dismiss anyway**.
4. A small **"2 dismissed"** link beside the heading opens the list: who dismissed what, when, and **Put back**. Once something is resolved it leaves this list too.

Dismissing only hides the callout. It doesn't refund, seat, message or close anything, and the item stays on its own page (Payments & refunds, Corporate enquiries, Drop-offs and so on). A held late payment also stays on its event's page, with no ×.

### When a dismissed callout comes back

It stays gone unless something new happens:

| Callout | Comes back when |
|---|---|
| Late payment | Its refund fails |
| Failed refund | The retry fails too |
| Chargeback | Its stage or deadline changes, or the deadline is 2 days away |
| Online event with no joining link | It's the day of the event |
| Online event with failing invites | The error changes |
| Calendar disconnected | It is reconnected, then drops again |
| Enquiry, membership | Never |
| Instagram chats | Another chat needs a person. Only the new ones are counted |
| Waitlist | Someone joins it, or a spot opens |
| Drop-offs | Someone new drops off. Only the new people are counted |

### When part of the list can't load

A plain row says what is missing ("Refunds and enquiries didn't load") with **Try again**. Home says "All clear. Nothing needs you right now." only when everything was checked.

---

## 2. Decisions

| # | Question | Recommendation |
|---|---|---|
| D1 | Does dismissing hide it for you, or for every admin? | Every admin. Otherwise all four of you clear the same row |
| D2 | Can money callouts be dismissed? | Yes, after the extra step. Yesterday's plan said no. You asked for every callout, and without it a refund you settled by UPI would never clear |
| D3 | Which memberships show? | Bought on the site, through chat or by payment link, including renewals, for 14 days |
| D4 | Do enquiries light the Events dot? | Yes. The phone Events page also gets a **Corporate enquiries** row, because there is no way to reach them from there now |

Not included, all still in yesterday's [Side Quest and admin build plan](https://claude.ai/artifact/QLCseAKuq8RB3oFfngERSz): failed confirmation emails, memberships about to end, counting only drop-offs who got as far as their details, and "Do now / This week" groups. Emailing the customer automatically when a refund fails is also left out; the message button covers it.

---

## 3. Build

### Migration `050_needs_you_dismissals.sql`

048 and 049 are reserved for Side Quest and the quiz. This needs neither, so it can go first.

```sql
create table public.needs_you_dismissals (
  item_key     text primary key check (char_length(item_key) between 1 and 120),
  seen_at      timestamptz not null,       -- newest thing the admin was looking at
  seen_state   text not null default '' check (char_length(seen_state) <= 120),
  dismissed_by text not null,
  dismissed_at timestamptz not null default now()
);
alter table public.needs_you_dismissals enable row level security;
revoke all on public.needs_you_dismissals from anon;
grant all on public.needs_you_dismissals to authenticated, service_role;
```

No policies, so only the Worker can use it. It holds ids and the admin's email, no customer details. Don't add a clean-up job: deleting old rows would bring callouts back.

### Worker

**`worker/src/admin/needs-you.ts` (new)** holds the rules, as plain functions that are easy to test:

- Each item gets `{ key, seen_at, state }`. It is hidden when a dismissal exists, nothing in it is newer than the stored `seen_at`, and its `state` is empty or unchanged.

| Item | `key` | `seen_at` | `state` |
|---|---|---|---|
| Late payment | `late_payment:<id>` | `created_at` | id of the latest failed refund |
| Failed refund | `refund:<razorpay_refund_id>` | `created_at` | |
| Chargeback | `dispute:<id>` | `created_at` | phase, `respond_by`, and `due` in the last 2 days |
| No joining link | `online_link:<event_id>` | now | `today` on the day (IST) |
| Invites failing | `online_invites:<event_id>` | now | short hash of the error, which can contain an address |
| Calendar disconnected | `online_calendar` | now | the connection's `connected_at` |
| Enquiry | `enquiry:<id>` | `created_at` | |
| Instagram | `instagram` | newest `needs_human_since` | |
| Waitlist | `waitlist:<event_id>` | newest `waitlist_at` | `open` when a spot is free |
| Membership | `member:<id>` | `paid_at` | |
| Drop-offs | `drop_offs:<event_id>` | newest `created_at` | |

- The three rows marked "now" have no time of their own, so only `state` decides for them.
- Dismissing a folded row sends one key per event or member, so a new one still shows by itself.
- The browser sends back the `seen_at` it was shown. Anything that arrived between loading and tapping is not hidden.

**`worker/src/admin/summary.ts`**

- Add three queries to the existing parallel batch: failed refunds, `new` enquiries, recent paid memberships. Look up newer refunds only when a failed one exists.
- Recent memberships: `status = 'paid'`, `paid_at` in the last 14 days, `never_expires` false, `source` not `community_host` or `legacy`, and not (`source = 'admin'` with `payment_provider = 'manual'`). Website purchases have an empty `source`, and a "not in" filter in the query would silently drop them, so filter on `source` in code. "Renewed" means the person had an earlier paid membership.
- After the lists are built, read dismissals for just those keys. Filtering by key avoids the 1,000-row limit as the table grows.
- **Mark dismissed items, don't remove them.** Each keeps its place with `dismissed: { by, at } | null`. The same lists feed the event page, guest list, events list and Drop-offs page, which must still show everything.
- `total` and `rooms` count only what is showing. For drop-offs and Instagram, also return the count of new people only.
- Raise the late payment and chargeback limits from 20 to 100, so dismissed ones can't push out live ones.
- Every Needs you query that fails adds its name to `needs_you.unchecked`. Late payments, chargebacks, drop-offs and the waitlist ignore errors today; they join this. If the dismissals can't be read, show everything.

**Routes** in `index.ts`, full admins only (guest admins are already sent elsewhere):

- `POST /api/admin/needs-you/dismiss` with `{ items: [{ key, seen_at, state }] }`
- `POST /api/admin/needs-you/restore` with `{ keys }`

Both take at most 100 items, check each key against the prefixes above, and refuse a `seen_at` in the future. A stale tab can't replace a newer dismissal with an older one.

**`instagram-inbox.ts`**: `summariseWaitingChats` also returns the newest wait and can count from a given time.

### Admin

- **`components/fr/NeedsYouRow.tsx` (new)**: one row component for label, title, text, buttons and ×. `NeedsYouSection.tsx` repeats this markup for every type today, and three more copies plus × on each would be hard to keep the same.
- **`NeedsYouSection.tsx`**: the new callouts, folded memberships (sharing the open/close code with drop-offs), "N dismissed", and the "couldn't check" row. `dismissible={false}` for the event page.
- **`useDismissNeedsYou`**: hides the row at once, calls the Worker, and puts it back with a message if that fails. `fetchAdmin` already refreshes the summary after any save, so counts and dots follow by themselves.
- **`DismissMoneyDialog.tsx`** and **`DismissedSheet.tsx`**, as in the mocks. "By you" for your own, otherwise the first part of the admin's email.
- **`App.tsx`**: give the toaster a `mobileOffset` using `--tab-bar-h`. Toasts would otherwise cover the bottom tabs.
- **`RefundPaymentSheet.tsx`**: optional `defaultPaise`. When it is less than the full amount, open on "Part of it" with that amount.
- **`Dashboard.tsx`**: "All clear" only when the summary loaded and `unchecked` is empty.
- **`PeopleRoom.tsx`**: use `rooms.people` instead of its own count, which would include dismissed ones.
- **`CorporateEnquiries.tsx`**: `?enquiry=<id>` scrolls to that enquiry and outlines it. **`EventsList.tsx`**: the phone row from D4.
- **× button**: 44 px tap area, with a label that says what it dismisses ("Dismiss: Karthik's failed refund").

---

## 4. Tests

- **Coming back:** each row of the table in section 1, both ways: stays hidden when nothing changed, returns when it should.
- **Race:** a drop-off that arrives after the page loaded still shows after dismissing.
- **Counts:** the badge, room dots and the People page agree after dismissing, putting back and Undo.
- **Other pages:** a dismissed late payment still shows on its event page and guest list. Dismissed drop-offs still show on the Drop-offs page.
- **Failed refunds:** hidden once a retry is pending or done, back if the retry fails, one row when the payment is also held, and a part-refund retries only its own amount. Include a partly cancelled booking: the retry must not change how much is still refundable.
- **Memberships:** bought, renewed, by payment link, recorded by hand, host perk.
- **Failures:** each query failing alone gives "couldn't check" and never "All clear". Dismissals failing shows everything.
- **Access:** guest admins are refused. Unknown keys and future times are refused.
- **On a phone:** every callout at 375 px wide, the toast above the tab bar, and the money dialog.

New: `worker/src/admin/needs-you.test.ts`. Extended: `summary.test.ts`, `NeedsYouSection.test.tsx`.

## 5. Release

1. Apply migration 050.
2. Deploy the Worker. The current Admin ignores the extra fields. It will count the new callouts in the badge before it can show them, so do step 3 straight after.
3. Push Admin.
4. Send a test enquiry through `/corporate`, check the callout and the Events dot, dismiss it on one phone and see it go on another, put it back, then mark it as junk.
5. Failed refunds can't be caused on purpose with real money, so that one relies on the tests and a mocked page.
6. Update `AGENTS.md`: the migration, table, two endpoints, and the rule that dismissed items are marked rather than removed.

To undo: roll back Admin and the Worker. The table can stay.
