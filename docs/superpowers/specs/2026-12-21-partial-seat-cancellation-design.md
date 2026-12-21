# Partial Seat Cancellation — Design Spec

**Date:** 2026-12-21  
**Status:** Approved design  
**Scope:** Full BGC admins · Confirmed multi-seat bookings (`seats > 1`)

---

## 1. Goal & Locked Decisions

Allow full BGC admins to cancel a subset of seats on a confirmed multi-seat booking (e.g., **2 of 3 seats**) so the cancelled seats immediately go back on sale, the remaining attendee(s) keep their confirmed booking untouched, perks unwind accurately, and the refund goes to **BGC Store Credit**, **Razorpay** (for Razorpay bookings), **Manual Cash / UPI Refund** (for manually paid bookings, auto-logging a Finance expense), or **No refund** — with zero risk of double-refunds if remaining seats are cancelled later.

| Decision | Choice |
|---|---|
| **Who can use it** | Full BGC admins only (guest/partner admins continue to get `403`, and cannot silently lower `seats` on confirmed bookings). |
| **Eligible bookings** | Confirmed bookings with `seats >= 2` only. Unpaid `pending` holds can still be cancelled in full or edited before payment. |
| **Refund modes** | **Razorpay bookings:** Store Credit, Razorpay Refund (Normal/Instant), or No refund.<br>**Manual UPI/cash bookings:** Store Credit, Manual Cash/UPI Refund (auto-logs a Finance `Refunds` expense), or No refund.<br>**₹0 bookings (free / host):** Seat reduction + perk unwinding with no refund UI. |
| **Mixed cash + credit split** | Cash-first (refund up to remaining cash paid via Razorpay/manual, with any overflow returning automatically to BGC Store Credit). |
| **Customer email** | Yes — one unified **"Booking updated"** email summarizing seats cancelled, seats still confirmed, and credit/refund details (replacing the separate Razorpay refund email during partial cancel to avoid duplicate emails), plus Apps Script fallback snippet. |
| **Consistency with full cancel** | Full cancellation (`CancelBookingDialog` + `worker/src/cancel.ts`) adopts the same remaining-value cap (preventing double refunds) and adds **Manual Cash/UPI Refund** for manual bookings so partial and full cancellations behave identically. |

---

## 2. Core Accounting & Data Invariants

A single `registrations` row is kept alive with its reduced `seats` count because `payment_orders`, `razorpay_payments`, `razorpay_refunds`, `finance_transactions` (`source_key = 'registration:<id>'`), `user_credits`, `replay_pass_claims`, `leads`, and `tournament_players` all reference `registrations.id`. Every partial cancellation is logged in an append-only audit table, `public.registration_seat_cancellations`.

### Why `registrations.total_amount` must NOT be reduced

1. `registrations_finance_income` (`031_razorpay_payments.sql`) syncs `finance_transactions` (`registration:<id>`) to `(total_amount * 100 + convenience_fee_paise) / 100.0` whenever `total_amount` changes.
2. On **Store Credit** refunds, BGC keeps the original cash — shrinking `total_amount` would falsely erase cash from Finance.
3. On **Razorpay** and **Manual Cash/UPI** refunds, cash leaving BGC is recorded as a separate **Refunds expense** (`source = 'refund'`), so gross income stays intact and `net = income - refund expense` reconciles to exact paise.

Therefore, on confirmed bookings:
- `total_amount` = original cash ticket price collected (INR, immutable during cancellations).
- `credits_applied` = original store credit spent at booking time (INR, immutable).
- `original_seats` = initial seat count before any partial cancellation.

### The No-Double-Refund Invariant

Original ticket value (excluding non-refundable Razorpay convenience fee):

`original_ticket_paise = (total_amount + credits_applied) * 100`

Settled value is partitioned into **four non-overlapping buckets**:

1. **Store credits returned:** `registrations.credited_amount_inr * 100`
2. **Value forfeited:** `registrations.forfeited_amount_paise` (e.g., `refund_mode = 'none'` on paid seats, or a cancellation fee withheld when refunding less than the cancelled seats' value)
3. **Manual cash refunded:** `SUM(cash_refund_paise)` from `registration_seat_cancellations` (`refund_mode = 'manual_refund'`)
4. **Razorpay cash refunded:** `LEAST(SUM(razorpay_refunds.amount_paise WHERE status IN ('pending', 'processed')), total_amount * 100)`

From these four buckets:

- `remaining_ticket_paise = max(0, original_ticket_paise - (B1 + B2 + B3 + B4))`
- **Remaining cash refundable (Razorpay):**
  - Partial cancel: `min(remaining_ticket_paise, razorpay_unrefunded_base_paise)` (ticket value only; excludes non-refundable convenience fee).
  - Final full cancel: `min(remaining_ticket_paise + remaining_conv_fee_paise, razorpay_unrefunded_total_paise)`.
- **Remaining cash refundable (Manual):**
  - `min(remaining_ticket_paise, total_amount * 100 - B3)`.

---

## 3. Per-Seat Pricing & Perk Unwinding Engine

1. **New bookings (`register.ts`, `register-manual.ts`):** Persist `original_seats` and `pricing_snapshot jsonb` (`seat_price_inr`, `existing_seats_at_booking`, `guild`).
2. **Existing bookings (`pricing_snapshot IS NULL`):** Reconstruct per-seat costs from `events.price`, `events.custom_questions`, `reg.custom_answers`, `reg.guild_member_id` → `guild_plans`, `reg.plus_ones_consumed`, `replay_pass_claims`, and `reg.promo_uses_consumed`. Sanity-check `round(sum(seat_costs)) === total_amount + credits_applied`; if mismatched (e.g., event price changed later), fall back cleanly to pro-rata `round(remaining_ticket_paise * seats_to_cancel / current_seats)` and label `pricing_source: 'pro_rata'`.
3. **Re-price remaining `seatsAfter = currentSeats - seatsToCancel`:**
   - **Guild Path tag-alongs:** `maxTagAlongs = max(0, seatsAfter - (selfSeatApplied ? 1 : 0))`; restore `max(0, currentPlusOnes - maxTagAlongs)` to `guild_path_members.plus_ones_used`.
   - **REPLAY passes:** Show claimed pass phones as checkboxes; enforce `keptClaims <= remainingPaidSeatsAfterGuild` and delete released rows from `replay_pass_claims`.
   - **Giveaway promos:** Restore `max(0, currentPromoUses - remainingPaidSeatsAfterGuildAndReplay)` to `user_promos.remaining_uses`.
   - **Community host:** Remaining cost ₹0, suggested refund ₹0, no perks touched.

---

## 4. Database Migration (`040_partial_seat_cancellations.sql`)

- Extends `public.registrations` (`original_seats`, `pricing_snapshot`, `credited_amount_inr`, `forfeited_amount_paise`, `refund_status` adds `'partial_credit'`).
- Creates `public.registration_seat_cancellations` (Worker-only RLS + `revoke all from anon` + `grant all to authenticated, service_role` + FK indexes).
- Extends `public.user_credits` (`seat_cancellation_id`, `'partial_cancellation'` reason, unique partial index per `seat_cancellation_id`).
- Creates atomic `SECURITY DEFINER` RPCs: `public.apply_partial_seat_cancellation(...)` and `public.record_manual_full_cancel_refund(...)`.
- Updates `analytics.registrations` and adds `analytics.registration_seat_cancellations` granted to `analytics_ro`.

---

## 5. Worker Endpoints & Email

- `GET /api/admin/registrations/:id` — includes `seat_cancellations`, `replay_pass_claims`, `refund_summary`.
- `POST /api/admin/registrations/:id/partial-cancel-preview` — stateless server preview (full admin only).
- `POST /api/admin/registrations/:id/cancel-seats` — executes Razorpay refund (when applicable, `skipEmail: true`) + atomic RPC + `booking_seats_cancelled` email (full admin only).
- `POST /api/admin/cancel-registration` — respects remaining value caps + supports `manual_refund` for manual bookings.
- `PATCH /api/admin/registrations/:id` — blocks lowering `seats` on confirmed bookings (`409`) and blocks naive reversal when partial cancellations or cash refunds exist (`409`).
- Email: `renderBookingSeatsCancelledEmail` / `sendBookingSeatsCancelledEmail` + Apps Script fallback doc in `docs/partial-seat-cancellation-apps-script-snippet.md`.

---

## 6. Admin UI

- Unified `CancelBookingDialog` with **Some seats** vs **All N seats** tabs for full admins on confirmed multi-seat bookings.
- `BookingDetail`: shows **Cancel some seats** + **Cancel entire booking**, original vs active seats, remaining booking value, and partial cancellation history.
- `RegistrationDrawer`: guards against decreasing `seats` on confirmed bookings with a link to **Cancel some seats**.
- `PersonDetail` / `UserDrawer`: human-readable label for `partial_cancellation`.
- `RegistrationsList` / `EventGuestsPage`: shows `Part credit` badge alongside `Part refund`.
