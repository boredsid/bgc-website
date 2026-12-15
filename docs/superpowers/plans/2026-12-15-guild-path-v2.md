# Guild Path v2: four plans, kept in an admin-editable plans table

**Status (2026-12-15):**
- **REPLAY:** shipped. boredsid/replay-website#76 is merged, its migration is applied, and its worker is deployed.
- **BGC:** built in one PR. The worker is deployed from the branch before merging, instead of the two PRs planned below.

Where the build differs from this plan:
- **Migration number:** `030_guild_plans.sql`, because `029` was taken by corporate-event work.
- **Purchase flow:** the site takes UPI payment *before* recording the purchase, so `GuildPurchase.tsx` re-checks the plan before showing the payment sheet. A `plan_changed` refusal that still slips through tells the buyer not to pay again.
- **Host grants:** `grantCommunityHostMembership` leaves `plan_id` to the insert trigger.
- **Host perk:** exempt from the "sold" freeze, so a developer can change it for every host at once.
- **No migration 030b:** the default `plan_version` from the first draft is gone, since memberships reference plan rows.

**Goal:** replace the three Guild Path tiers with four new plans. Store every plan (price, term and benefits) as a **row in the database** that full admins edit from a new **Plans & prices** page, instead of copying it into code. Nobody who already paid loses anything, and community hosts keep what they get today.

| Plan | Price | Term | Events | Tag-along | REPLAY passes |
|---|---|---|---|---|---|
| Initiate | ₹999 | 1 month | 100% off every event | none | none |
| Adventurer | ₹2,499 | 3 months | 100% off every event | 1 free tag-along seat | 25% off |
| **Pathfinder** (new) | ₹4,999 | 6 months | 100% off every event | 2 free tag-along seats | 50% off |
| Guildmaster | ₹7,999 | 12 months | 100% off every event | 4 free tag-along seats | 100% off |

"Every event" excludes REPLAY: REPLAY tickets are sold on replaycon.in and get the REPLAY column instead.

**Removed:**
- Initiate's "Free if you've attended 10+ events in the last year" note. It was never implemented in code.
- The 20% / 10% discounts.
- "Early access to all events" and "Exclusive Guild Path only events" as advertised benefits.

**Kept:** "All tiers are applicable for a maximum ticket price of ₹1,000 per event and are inclusive of cover charges." It is now enforced in code for the first time (Decision 3).

## Decisions (Siddhant, 2026-12-15)

1. **Honour old terms until expiry.** Every membership keeps the benefits it was sold with. Old Initiates keep 20% off their own seat and 10% off one tag-along per event. Old Adventurers keep 1 tag-along and their REPLAY terms. Old Guildmasters keep 5 tag-alongs.
2. **Community hosts keep the 20% perk.** The free, never-expiring host membership stays on the original Initiate benefits. It is shown as **"Community host perk"**, not "Initiate".
3. **The ₹1,000 rule means the Guild Path covers up to ₹1,000 per seat.** On a ₹1,400 seat, a member pays ₹400, and free tag-along seats work the same way. It applies to every plan, old and new, since it was always in the published terms. No event in the last 6 months cost more than ₹600, so in practice nobody loses anything.
4. **Tag-alongs are N free seats, in any mix.** This is today's behaviour: a Pathfinder may bring both tag-alongs to one event. The copy keeps the wording "one tag along for N events".
5. **Plans live in a table that full admins edit** (asked for after the first draft). Admins change the numbers: price, term, discounts, tag-along seats, REPLAY %, the ₹1,000 amount, whether it's on sale, badge, colour and one extra line of copy. **The discount rules stay in code.**

## What admins can and can't change

| Admins change, on the Plans & prices page | Stays in code (a developer changes it) |
|---|---|
| Price, how long it lasts | The four plan families (Initiate, Adventurer, Pathfinder, Guildmaster) and their order. Adding a fifth needs a migration and a REPLAY update. |
| Event discount %, free tag-along seats, REPLAY pass discount %, the "covers up to ₹X per ticket" amount | *How* a discount is calculated: own seat once per event, tag-along seats, the per-seat cap |
| On sale or not; badge ("Recommended"); card colour (palette swatches); one extra benefit line | The order of discounts (Guild → REPLAY pass → giveaway promo → credits) |
| | The community host perk. It is shown read-only, because a change would reach every host at once (see Follow-ups). |

**The rule that makes "honour old terms" automatic: a plan someone has bought is never changed.**
- Each membership points to the exact plan row it was sold under.
- Editing the price or benefits of a plan nobody has bought yet (for example a draft) edits it in place.
- Once anyone has bought it (including a pending, unpaid purchase), saving creates a **new version**. The old version goes off sale, and its members keep their terms until their membership ends.
- The database enforces this, so a bug or a stale admin form can't break it.

## What exists today (and what has to move)

**Live data (2026-12-15, read-only queries):**
- Active paid memberships: Initiate 2 (the last expires 2026-12-31), Adventurer 3 (the last 2027-01-15), Guildmaster 5 (the last 2027-08-19).
- 32 community-host rows: tier `initiate`, never expiring.
- No `pending` or `cancelled` membership rows.
- One booking has ever used more than one plus-one at once.
- Upcoming events over ₹1,000: none. Most expensive event in 180 days: ₹600.
- Constraint name confirmed: `guild_path_members_tier_check`.

**Tier facts are hard-coded in many places. All of these go, or read from the table instead:**

| Where | What it hard-codes |
|---|---|
| `src/lib/guild-tiers.ts` | Card copy, prices, terms. **Deleted.** |
| `worker/src/guild-purchase.ts` | `VALID_TIERS`, `TIER_PRICES`, `TIER_DURATION_MONTHS`, `TIER_DISPLAY_NAME` |
| `worker/src/mcp/info-tools.ts` | `GUILD_TIERS`, a third copy of the card copy |
| `admin/src/lib/guildTerm.ts` | `TIER_DURATION_MONTHS`. **The table is deleted;** terms come from each membership's plan. |
| `worker/src/guild.ts` | `TIER_RANK` |
| `worker/src/admin/community-hosts.ts:63` | Its own `rank` map |
| `worker/src/register.ts` | Guild step: the 20%/10% maths, plus-one caps `adventurer ? 1 : 5` |
| `worker/src/admin/register-manual.ts:205-233` | Same, and its `else` branch treats **any** non-Initiate tier as cap 5 |
| `src/components/RegistrationForm.tsx:381-424` | Display mirror: switches on `discount === '20' \| 'free'`, names the tier `guildmaster ? 'Guildmaster' : 'Adventurer'` |
| `worker/src/lookup-phone.ts:31-42` | Caps 1 / 5, `discount` `'free' \| '20'` |
| `worker/src/cancel.ts:68-71` | Refunds plus-ones only for `adventurer` / `guildmaster`, to the newest row of that tier |
| Tier enums | DB `guild_path_members_tier_check`, `worker/src/admin/guild-members.ts:18`, `export-guild.ts:8`, `email-templates.ts:38`, `mcp/write-tools.ts:234`, `admin/src/lib/types.ts:108`, `GuildDrawer.tsx:119-121`, `GuildList.tsx:309-311` |
| **REPLAY repo** (`~/Projects/replay-website`) | `worker/src/pricing.ts` `calculateDiscount` (Initiate 20%, Adventurer 100% up to edition `adventurer_cap`, Guildmaster 100%), its mirror in `src/components/RegisterForm.tsx:41-56`, `GuildTier` in 3 places, DB check `guild_tier_at_purchase in (…)` |

**Latent bugs a naive change would trigger:**
- `pickBestMembership` ranks by tier name. A host who buys the new Initiate holds two `initiate` rows. The tie goes to the later expiry, the host row's `2999-12-31`, so they'd be charged at 20%.
- Cancelling refunds plus-ones to the newest row of the tier. Once old and new versions of a plan can be active together, that can be the wrong row.
- `setMonth(+n)` overflows: 31 Jan + 1 month = 3 March. With 1-month terms this happens every month.
- REPLAY is already fail-safe for unknown tiers: `calculateDiscount` returns 0, and `resolveDiscount` then never writes the tier. So no failed bookings, but no Pathfinder discount until REPLAY ships.

## Design

### 1. `guild_plans`: one row per version of a plan

| Column | Meaning |
|---|---|
| `id` uuid | |
| `tier` | Family: `initiate` \| `adventurer` \| `pathfinder` \| `guildmaster` (fixed list) |
| `kind` | `member` (sold) \| `community_host` (the host perk, exactly one row) |
| `version` int | 1, 2, 3… within a family; unique `(tier, kind, version)` |
| `name` | "Pathfinder", "Community host perk" |
| `price_inr`, `term_months` | `term_months` is null only for the host perk (never expires) |
| `event_discount_percent` | Own seat, once per event |
| `tag_along_kind` | `allowance` (N free seats over the term, any mix) \| `second_seat` (original Initiate and host perk: one extra seat per event at `tag_along_percent`, no counter). **Not exposed to admins**; new versions copy it. |
| `tag_along_seats`, `tag_along_percent` | Admins edit seats only; `allowance` is always 100% |
| `replay_discount_percent`, `replay_discount_max_inr` | REPLAY first-ticket discount; max null = none |
| `seat_discount_cap_inr` | "Covers up to ₹X per ticket"; null = no limit |
| `on_sale`, `first_on_sale_at` | At most one on-sale `member` version per family (partial unique index) |
| `badge`, `color`, `extra_benefit` | Display only. `color` is one of the six palette colours. |
| `created_at/by`, `updated_at/by` | Audit. Versions are the history. |

Card order is the family order (Initiate → Guildmaster), so there is no ordering field to maintain.

**Seeded by the migration:**
- **Today's plans as version 1, on sale:**
  - Initiate ₹600 / 3 months: 20%, second seat 10%, REPLAY 20%, extra line "Early access and Guild Path only events".
  - Adventurer ₹2,000 / 3 months: 100%, 1 seat, REPLAY 100% max ₹1,000.
  - Guildmaster ₹8,000 / 12 months: 100%, 5 seats, REPLAY 100%.
- **The new plans as drafts, not on sale:**
  - Initiate v2 ₹999 / 1 month: 100%, 0 seats, REPLAY 0.
  - Adventurer v2 ₹2,499 / 3: 100%, 1 seat, REPLAY 25%.
  - Pathfinder v1 ₹4,999 / 6: 100%, 2 seats, REPLAY 50%.
  - Guildmaster v2 ₹7,999 / 12: 100%, 4 seats, REPLAY 100%.
- **Host perk:** tier `initiate`, ₹0, never expires, 20%, second seat 10%, REPLAY 20%.
- **Every row:** `seat_discount_cap_inr = 1000`.
- **Look:** colours Initiate `#4ECDC4`, Adventurer `#FFD166`, Pathfinder `#A8E6CF`, Guildmaster `#C3A6FF`. Badges: Adventurer "Recommended", Guildmaster "Best Value".
- The v1 REPLAY numbers are what REPLAY charges today: its edition `adventurer_cap` has been ₹1,000 on every edition.

**Going live is an admin action, not a deploy.** The code ships while the old plans are still on sale. Siddhant then puts the four drafts on sale from the Plans page, and switching back is the same action. Because the site, worker, MCP and admin all read the same rows, there is no window where the page shows one price and the worker charges another.

### 2. Memberships point at their plan

- `guild_path_members.plan_id` is not null, with a **composite FK `(plan_id, tier) → guild_plans (id, tier)`**. The existing `tier` column stays: finance, exports, REPLAY and `discount_applied` all read it, and the FK keeps it consistent with the plan.
- Backfill: host rows (`source = 'community_host'`) get the host perk, and every other row gets version 1 of its tier.
- A `before insert` trigger fills a missing `plan_id`: the host perk for host rows, otherwise the on-sale version of `tier`. If nothing is on sale it raises "No Initiate plan is on sale". This keeps the old worker working during rollout and backs up every future insert path.
- `registrations.guild_member_id` records which membership gave the discount. It is used for tag-along refunds and reporting.

### 3. Database guards and the two RPCs

- **Sold plans can't change.** A `before update` trigger on `guild_plans` raises `guild_plan_sold` if any price, term or benefit column changes while a membership references the row. `tier`, `kind` and `version` never change. Display columns (`on_sale`, `badge`, `color`, `extra_benefit`) may.
- **Nothing sold can be deleted:** the FK has no `on delete` clause, so it restricts.
- **`guild_plan_save(p_plan_id, p_fields jsonb, p_put_on_sale boolean, p_actor text)`** (`security definer`, execute granted to `service_role` only, locks the family's rows top-down like the tournament RPCs):
  - Never sold: update in place.
  - Sold, and only display fields changed: update in place.
  - Sold, with terms changed: insert `version = max + 1`, copying the code-only columns (`tag_along_kind`, `tag_along_percent`) and applying the changes.
  - Then, if `p_put_on_sale`, put the result on sale and take the family's previous on-sale version off.
  - Returns the row plus `created_new_version`.
- **`guild_plan_set_on_sale(p_plan_id, p_on_sale, p_actor)`:** putting a version on sale takes its sibling off in the same transaction, and sets `first_on_sale_at` the first time. Taking one off sale leaves the family with nothing on sale, which is allowed (that plan just isn't sold). The host perk is refused.
- **Grants** (AGENTS.md new-table rule): `grant all on public.guild_plans to authenticated, service_role;`. **No `anon` grant:** the public site reads plans through the worker (§5), so audit columns holding admin emails are never exposed. RLS is enabled with no policies.

### 4. Shared worker module: `worker/src/guild-plans.ts` (new)

It holds no prices; it is just logic over rows.
- `GuildPlan` type; `TIER_ORDER` (the fixed family order).
- `fetchPlansOnSale(supabase)`, `fetchPlanOnSale(supabase, tier)`.
- `planBenefitLines(plan)`, the **only** card-copy generator:
  - `Flat {p}% off every event (excluding REPLAY)`
  - `Flat 100% off for one tag along for {n} event(s)`, or for second-seat plans `Flat {pct}% off for one tag along`
  - `Flat {r}% off for REPLAY passes` (+ ` (up to ₹{max})`)
  - the extra line
  - `Valid for {m} month(s)`, or `Never expires`
- `planFootnote(plans)`. If every on-sale plan shares a cap X, it returns *"All tiers are applicable for a maximum ticket price of ₹X per event and are inclusive of cover charges."* (today's sentence). If caps differ, each card gets its own "Covers tickets up to ₹X…" line instead.
- `benefitsFromPlan(plan)`, the numbers the pricing step needs.
- `compareMemberships(a, b)`, the ranking (§6).
- `addMonthsClamped(startIso, months)`: 31 Jan + 1 = 28/29 Feb.
- `adminPlanLabel(plan)`. Labels never show version numbers to admins: "Adventurer · ₹2,000 plan · from Apr 2026", with "(on sale)" for the current one.

### 5. Who reads the plans

| Reader | How |
|---|---|
| Public site `/guild-path` | New **`GET /api/guild-plans`** on the worker: on-sale plans with generated `benefits`, `price_label`, `period_label`, colour, badge, plus `footnote`. Sent with `Cache-Control: public, max-age=60`, so an admin change shows within a minute and nothing needs rebuilding. |
| Agent markdown for `/guild-path` | Rendered live in `functions/_middleware.ts` from the same endpoint (`PUBLIC_WORKER_URL`), like `/calendar`. Falls back to the built copy. |
| MCP `get_guild_info` / `join_guild_path` | Same worker functions |
| Purchase, lookup, register, register-manual, guild-status, cancel | The membership row's embedded plan (§6–§9) |
| Admin Plans page; Guild list and drawer | `/api/admin/guild-plans`; memberships come back with their plan embedded, so **term lengths come from the plan**. |
| REPLAY | Numbers in `/api/guild-status` (§9) |

### 6. Which membership applies

`getActiveMembership` selects each active row with its plan embedded (`…, guild_plans(*)`, one query). `pickBestMembership` sorts by:
1. `member` before the host perk;
2. family order;
3. event discount %;
4. tag-along seats;
5. expiry, last.

So a host holding any paid plan is charged on the paid plan, a new Initiate beats an original one, and an original Guildmaster (5 seats) beats a new one. `TIER_RANK` and the copy in `community-hosts.ts` are deleted.

### 7. The Guild step of the price pipeline: one shared helper

Add `applyGuildPathSeats` to `worker/src/pricing.ts`. Both `register.ts` and `admin/register-manual.ts` call it. That deletes two copies of the tier maths and fixes register-manual's "anything else is cap 5" branch.

```ts
export function applyGuildPathSeats(args: {
  seatPrice: number; seats: number; existingSeats: number;
  eventDiscountPercent: number; seatDiscountCap: number | null;
  tagAlong: { kind: 'allowance'; remaining: number } | { kind: 'second_seat'; percent: number };
}): { seatCosts: number[]; selfSeatFree: boolean; tagAlongsUsed: number }
```

- **Discount per seat** = `min(seatPrice × percent / 100, cap ?? ∞)`, and seat cost = `seatPrice − discount`. Costs stay unrounded per seat and the caller rounds the total, exactly like today's Initiate branch, so original-plan totals come out the same.
- **Own seat:** discounted only when `existingSeats === 0` (unchanged).
- **`second_seat`:** one more seat at `percent` when `existingSeats + selfSeats < 2` (today's rule, moved).
- **`allowance`:** up to `min(seats − selfSeats, remaining)` seats at 100%, capped (Decision 4).
- **`selfSeatFree`** stays "own seat cost ₹0". REPLAY-pass stacking is unchanged: a capped ₹1,400 seat still counts as paid, so a pass can cover the remaining ₹400.
- The rest of the pipeline is unchanged (REPLAY passes → promo → credits).
- `discount_applied` keeps the tier name. `guild_member_id` records the exact membership.

**Display mirror.** Move the frontend copy out of `RegistrationForm.tsx` into a pure `src/lib/guild-pricing.ts` (house convention: a hand-copy). It is fed **numbers from `/api/lookup-phone`**, never tier names. A worker test imports both and checks they agree over a shared case table.

### 8. Tag-along bookkeeping

- **Register and manual register** write `guild_member_id`, and increment `plus_ones_used` on **that** row.
- **Cancel** refunds to `guild_member_id` when set. Otherwise it falls back to today's tier match, widened to include `pathfinder`.
- The column keeps its name `plus_ones_used`; the UI says "tag-along".

### 9. API responses: all additive

**`/api/lookup-phone` `membership`:**
- Existing fields keep their meaning, for any cached old copy of the site: `discount` is `'20'` for second-seat plans and `'free'` otherwise, and `plus_ones_remaining` is unchanged.
- New: `label` ("Pathfinder", "Community host perk") and:

```jsonc
"benefits": { "event_discount_percent": 100, "seat_discount_cap": 1000,
              "tag_along": { "kind": "allowance", "remaining": 2 } }   // or { "kind": "second_seat", "percent": 10 }
```

**`/api/guild-status`** (REPLAY's contract):
- `{tier, active}` is unchanged.
- New: `label` and `replay_discount: { percent, max_inr }`.
- REPLAY applies `min(round(base × percent / 100), max_inr ?? ∞, base)` to the member's first ticket. That way REPLAY never needs to know about versions, the host perk or future price changes.

**`/api/guild-purchase`:**
- **Request:** the site sends `plan_id` and `expected_price_inr`. MCP, and any cached old copy of the site, send `tier`, which means the on-sale version of that tier.
- **Refusals:**
  - If the plan is no longer on sale, or its price changed since the page loaded: **409 `plan_changed`**, with that family's current on-sale plan (or null).
  - A tier with nothing on sale: 400 "Initiate isn't on sale right now".
- **On success:**
  - The insert carries `plan_id`.
  - Expiry is `addMonthsClamped(term_months)`.
  - The response adds `amount`, `tier`, `name`, `starts_at` and `expires_at`, and the site's payment step shows the **server's** amount.
- Renewing while still active starts a new term today, as now (see Follow-ups).

## The Plans & prices page (admin)

Route `/guild/plans`, opened from a **"Plans & prices"** button in the Guild page header. That works on mobile too, since Guild is a bottom tab. Only full admins reach it: guest-admin requests are routed to `handleGuestRequest` and never reach `/api/admin/guild-plans`.

**Main view:** one card per family, in family order.
- A **live preview** of the on-sale version, in its colour, with its price, bullets and badge. It is the same card the site shows, rendered from the admin-side copy generator.
- A status chip: "On sale" or "Not on sale".
- A members line, for example "3 active members on this version · 2 on older versions".
- Buttons: **Edit**, and **Take off sale** / **Put on sale**.
- **Drafts** are listed under their family, each marked "Draft, not on sale yet", with Edit, Put on sale and Delete draft. Only never-sold drafts can be deleted.
- An **Older versions** section that opens to show each past version with price, dates, who changed it, the active-member count, and "Put back on sale".
- At the bottom, a **read-only Community host perk** card: "20% off their own seat, 10% off one tag-along, 20% off REPLAY · 32 hosts · Ask a developer to change this."

**Edit drawer** (`/guild/plans/:id`), with the live card preview at the top:

| Field | Input (single-tap where possible) |
|---|---|
| Price | ₹ number |
| Lasts | Chips: 1 · 2 · 3 · 6 · 12 months, plus "Other" (1–24) |
| Event discount | Chips: 100% · 50% · 25% · 20%, plus custom (0–100) |
| Free tag-along seats | Stepper, 0–10 |
| REPLAY pass discount | Chips: none · 25% · 50% · 100%, plus custom; optional "up to ₹…" |
| Covers up to | ₹ per ticket (default 1,000), or a "No limit" switch |
| Badge | Optional text, with suggestions "Recommended" and "Best Value" |
| Colour | Six palette swatches |
| Extra benefit line | Optional, 80 characters max |

**Saving says what will happen, in concrete terms:**
- **Never sold (or only display fields changed):** the button reads "Save". If it is on sale, the change is live on the site within a minute, and the confirmation says so.
- **Sold, terms changed:** the button reads "Save as new version" and opens a confirmation. For example: *"5 people hold Adventurer at ₹2,499. They keep those terms until their membership ends. From now on, new buyers pay ₹2,999 for: [bullets]."* It offers two buttons: **Save and put on sale** and **Save as draft**.
- **Take off sale:** *"Pathfinder will disappear from the Guild Path page and can't be bought, including by AI agents using BGC's MCP server. The 3 current members keep it until it ends."* An extra warning appears if it is the last plan on sale.
- **Plain-English validation with suggested fixes:**
  - Price 0–1,00,000. Above ₹20,000 it warns: "That's well above any plan so far. Did you add an extra zero?"
  - 100% event discount with "No limit": "With no limit, a ₹3,000 event would be completely free. Most plans cover up to ₹1,000."
  - Badge and extra line have length limits.
  - The page never shows a raw error code. `guild_plan_sold` from a stale form becomes: "Someone bought this plan while you were editing. Save again to create a new version."

**Worker endpoints** (`worker/src/admin/guild-plans.ts`, added to the flat router in `worker/src/index.ts`):
- `GET /api/admin/guild-plans`: every version grouped by family, with active and total member counts, plus the host perk.
- `PATCH /api/admin/guild-plans/:id`: validate, then `guild_plan_save`.
- `POST /api/admin/guild-plans/:id/on-sale` with `{ on_sale }`: `guild_plan_set_on_sale`.
- `DELETE /api/admin/guild-plans/:id`: never-sold drafts only.

## Implementation

Three PRs, deployed in a fixed order (see Rollout):
- **PR 1:** BGC migration + worker.
- **PR 2:** BGC site + admin + docs.
- **PR R:** the REPLAY repo.

PR 1 must not change anything under `src/` that the site renders, because merging it triggers a Pages build. The only `src/` file it adds, `src/lib/guild-pricing.ts`, is imported by nothing until PR 2.

### Part A — Database (PR 1): `supabase/migrations/029_guild_plans.sql`

1. **Tier check.** Recreate `guild_path_members_tier_check` with `'pathfinder'` added.
2. **Plans table.** `create table public.guild_plans (…)` per §1, with these constraints:
   - `unique (tier, kind, version)` and `unique (id, tier)` (the composite FK target);
   - `check ((kind = 'community_host') = (term_months is null))`;
   - `check (kind = 'member' or (price_inr = 0 and not on_sale))`;
   - range checks on every number;
   - colour limited to the palette.
3. **Indexes:** `create unique index … on guild_plans (tier) where on_sale and kind = 'member'` and `create unique index … on guild_plans (kind) where kind = 'community_host'`.
4. **Security:** enable RLS (no policies), then `grant all on public.guild_plans to authenticated, service_role;`.
5. **Seed rows** per §1, with `created_by = 'migration:029'`. Set `first_on_sale_at` for the version-1 rows to their launch date, 2026-04-14.
6. **Membership link:**
   - `alter table guild_path_members add column plan_id uuid;`
   - backfill (host rows → host perk; others → version 1 of their tier);
   - `set not null`;
   - `add constraint guild_path_members_plan_fk foreign key (plan_id, tier) references guild_plans (id, tier);`
   - index on `plan_id`.
7. **Insert trigger** filling `plan_id` (§2).
8. **Immutability trigger** on `guild_plans` (§3).
9. **RPCs** `guild_plan_save` and `guild_plan_set_on_sale` (§3). Mark them `security definer`, revoke execute from `public` / `anon` / `authenticated`, and grant it to `service_role`.
10. **Registrations:** `alter table registrations add column guild_member_id uuid references guild_path_members(id) on delete set null;` plus a partial index.

Then:
- **Before production,** exercise the triggers and RPCs on a local Supabase (`supabase start`) or a Supabase branch. Cases: edit an unsold draft in place; edit a sold version, which must create a new version; a sold-row update straight from SQL, which must be refused; put-on-sale swapping siblings; two on-sale versions in one family, which must be refused; deleting a sold version, which must be refused; inserting a membership without `plan_id`; changing a membership's `tier` without its plan, which the FK must refuse.
- **Apply via the controlled path:** run `supabase migration list --linked` first (AGENTS.md finance gotcha).
- **Verify:** every membership has a plan; the 32 host rows point at the host perk; 3 member plans are on sale.
- The finance trigger's `initcap(new.tier)` already renders "Pathfinder", and `amount = 0` still keeps host rows out of finance.

### Part B — Worker (PR 1)

| # | File | Change |
|---|---|---|
| B1 | `worker/src/guild-plans.ts` (new) | §4 |
| B2 | `worker/src/guild.ts` | `MembershipRow` gains `plan_id` and `plan`. `getActiveMembership` embeds the plan. `pickBestMembership` uses `compareMemberships`. Delete `TIER_RANK`. `grantCommunityHostMembership` sets `plan_id` to the host perk on insert **and** on revive. |
| B3 | `worker/src/pricing.ts` | `applyGuildPathSeats` (§7). |
| B4 | `worker/src/register.ts` | Replace the `if (member)` block with `benefitsFromPlan` + `applyGuildPathSeats`. Write `guild_member_id`. Increment tag-alongs by membership id. The `guild_path_exclusive` gate is unchanged (Assumption A3). |
| B5 | `worker/src/admin/register-manual.ts` | Same as B4. Host-seat mode still skips the pipeline. |
| B6 | `worker/src/guild-purchase.ts` | §9: `plan_id` + `expected_price_inr`, or `tier`; 409 `plan_changed`; insert `plan_id`; `addMonthsClamped`; richer response. Delete the four local tables. The email gets `tier_name = plan.name` and `period_months = plan.term_months`. |
| B7 | `worker/src/guild-plans-public.ts` (new) + router | `GET /api/guild-plans` (§5). |
| B8 | `worker/src/lookup-phone.ts` | `label` and `benefits` from the plan, with the legacy fields derived from it (§9). |
| B9 | `worker/src/guild-status.ts` | Add `label` and `replay_discount`. |
| B10 | `worker/src/cancel.ts` | Refund to `guild_member_id`, with the legacy fallback (now including `pathfinder`). |
| B11 | `worker/src/admin/guild-plans.ts` (new) + router | The admin endpoints above, with validation mirroring the DB ranges in plain English. |
| B12 | `worker/src/admin/guild-members.ts` | List and get embed `plan` (name, version, term, `adminPlanLabel`). **PATCH takes `plan_id`, not `tier`**, and sets `tier` from the plan. Only on-sale plans, or the row's own plan, are accepted. Host rows are locked: "This is a community host's free perk. Change it from Community hosts." |
| B13 | `worker/src/admin/export-guild.ts` | Add `pathfinder`, and a `plan` column (`adminPlanLabel`) after `tier`. |
| B14 | `worker/src/admin/community-hosts.ts` | Delete the local `rank` map and use `pickBestMembership`. Add `membership_label`. |
| B15 | `worker/src/admin/search.ts` | Embed the plan and return a label. |
| B16 | `worker/src/email-templates.ts` | `tier_key` union gains `'pathfinder'`; the HTML is unchanged. **Apps Script parity:** before deploying, confirm `Code.gs`'s Guild email doesn't branch on `tier_key`. If it does, add `pathfinder` there, since a Resend failure falls back to it. |
| B17 | `worker/src/mcp/info-tools.ts` | Delete `GUILD_TIERS` and build from `fetchPlansOnSale` + `planBenefitLines`, adding `footnote` and a REPLAY note (bought on replaycon.in). `my_status` adds `label` and `tag_alongs_remaining`. |
| B18 | `worker/src/mcp/write-tools.ts` | `join_guild_path` enum gains `pathfinder`. Its description says to call `get_guild_info` first, since a family may be off sale. Relay the amount from the purchase response, keeping the re-read as fallback (MCP rule: unknown, never wrong). |
| B19 | `worker/src/mcp/protocol.ts` + `public/.well-known/mcp/server-card.json` | Bump `SERVER_INFO.version` (minor) and update the static card to match. |
| B20 | `public/openapi.json` | Add `GET /api/guild-plans` as an agent-safe read (optional but cheap). |
| B21 | `src/lib/guild-pricing.ts` (new) | Pure mirror of `applyGuildPathSeats`, taking the lookup's `benefits`. |

### Part C — Public site (PR 2)

| # | File | Change |
|---|---|---|
| C1 | `src/lib/guild-tiers.ts` | **Delete.** |
| C2 | `src/components/GuildPurchase.tsx` | Fetch `GET /api/guild-plans` on load, showing card skeletons while it loads. If it fails: "Couldn't load the plans. Refresh, or message us on WhatsApp." Render the cards from the response, using its colour, badge, bullets and footnote. Grid `grid-cols-1 md:grid-cols-2 lg:grid-cols-4`, `max-w-6xl`; a variable number of cards (0–4) must lay out cleanly. Purchase sends `plan_id` + `expected_price_inr`. On a `plan_changed` 409 it says "This plan's price just changed to ₹X", offering "Continue at ₹X" or going back to the cards. The payment step shows the server's amount. |
| C3 | `src/pages/guild-path.astro` | Hero becomes something like "Play every BGC event free, bring a friend, and save on REPLAY." Meta description to match. **Remove the hard-coded ₹1,000 sentence**: it now comes from `footnote`, worded the same. |
| C4 | `src/pages/index.astro:131` | Teaser wording that survives price edits: "Free BGC events, free tag-alongs and REPLAY savings." |
| C5 | `src/components/RegistrationForm.tsx` | Replace lines ~381–424 with `src/lib/guild-pricing.ts` fed by `membership.benefits`. The label uses `membership.label`: "Pathfinder: your seat free, 1 tag-along applied (1 left)", "Community host perk: 20% off your seat, 10% off second seat". When the cap bites, add "(Guild Path covers ₹1,000 of each seat)". Fall back to the legacy fields if `benefits` is missing. |
| C6 | `src/lib/types.ts` | `PhoneLookupResponse.membership` gains optional `label` and `benefits`. |
| C7 | `functions/_middleware.ts`, `src/lib/agent-markdown.ts` | Add a live `/guild-path` renderer, `guildPathMarkdown(workerUrl)`, from `GET /api/guild-plans`, falling back to the built `index.md`. The middleware's `LIVE` map passes `env` through. The `Content-Signal` header is unchanged. |

### Part D — Admin tool (PR 2)

Plain English, no IDs, mobile-first (AGENTS.md design rules).

| # | File | Change |
|---|---|---|
| D1 | `admin/src/lib/guildPlan.ts` (new) | Hand-copies of `planBenefitLines` (for the live preview) and `adminPlanLabel`, plus a `GuildPlan` type. |
| D2 | `admin/src/pages/GuildPlans.tsx`, `GuildPlanDrawer.tsx` (new), routes in `App.tsx` | The page and drawer above, with a "Plans & prices" button on `GuildList`. |
| D3 | `admin/src/lib/guildTerm.ts` | Delete `TIER_DURATION_MONTHS`. `membershipExpiry(startsAt, termMonths)` takes the months from the row's embedded plan and clamps to month-end like the worker. Update callers `GuildList.tsx:105, 138, 149` and `GuildDrawer`. A pending original-plan purchase confirmed after cutover still gets its own term. |
| D4 | `admin/src/lib/types.ts` | `GuildMember` gains `plan_id` and `plan`; `tier` union gains `'pathfinder'`. |
| D5 | `admin/src/pages/GuildDrawer.tsx` | The tier select becomes a **Plan** select: on-sale plans plus the row's own, labelled with `adminPlanLabel`. A line explains "Original terms, honoured until it ends" for older versions. "Plus-ones used" becomes **"Tag-alongs used (of N)"**. Host rows are locked. |
| D6 | `admin/src/pages/GuildList.tsx` | The tier filter adds Pathfinder. The tier cell and mobile line use `adminPlanLabel`. |
| D7 | `admin/src/pages/ManualRegistrationDrawer.tsx:447-451` | Banner: "Active {label} · {n} tag-along(s) left · covers up to ₹{cap} a seat". |
| D8 | `admin/src/pages/CommunityHosts.tsx`, `UserDrawer.tsx` | "free Initiate membership" becomes "free community host perk (20% off their own seat, 10% off one tag-along)". Use `membership_label`. |
| D9 | `admin/src/components/SearchOverlay.tsx:135` | Use the label from B15. |

### Part E — REPLAY repo (PR R, `~/Projects/replay-website`)

| # | Where | Change |
|---|---|---|
| E1 | New migration | Recreate the `guild_tier_at_purchase` check with `'pathfinder'` (look up the constraint name first). |
| E2 | `worker/src/bgc-client.ts` | `GuildTier` gains `pathfinder`. `GuildStatus` gains optional `label` and `replay_discount`. Validate (percent 0–100, `max_inr` null or ≥ 0), and otherwise ignore it and fall back. |
| E3 | `worker/src/pricing.ts` | With `replay_discount` present: `min(round(base × percent / 100), max_inr ?? ∞, base)`. Otherwise today's table, unchanged. |
| E4 | `worker/src/register.ts`, `lookup-phone.ts`, `promo-preview.ts` | Pass the status through, and return `replay_discount` and `label` to the browser. First-ticket-only, blocking repeat bookings, and promo-vs-Guild (larger wins) are all unchanged. |
| E5 | `src/components/RegisterForm.tsx` | Mirror E3. Build the label from the numbers ("Pathfinder (50% off your first ticket)"). A 0% discount shows no Guild line. |
| E6 | `src/lib/types.ts`, `admin/src/lib/types.ts`, `admin/src/lib/discount-source.ts` | Add `pathfinder`. |
| E7 | `src/pages/index.astro:249` | Wording that survives BGC price edits: "If you're on the BGC Guild Path, your plan gets you money off REPLAY, up to a free ticket." Stop reading `adventurer_cap` there. |
| E8 | REPLAY `AGENTS.md` | Rewrite the Guild Path discount table. Note that `replay_discount` is BGC-owned, additive, and set per plan from BGC's admin. |
| E9 | Tests | `pricing`, `bgc-client`, `register`, `lookup-phone`, RegisterForm, `discount-source`. |

Edition `pricing.adventurer_cap` stays until the last original Adventurer expires (2027-01-15); the fallback path still reads it.

### Part F — Docs and memory (PR 2)

- **AGENTS.md:**
  - Tables: new `guild_plans` row ("no public read; served by `GET /api/guild-plans`"); `guild_path_members.plan_id`; `registrations.guild_member_id`.
  - Migrations list: 029.
  - Endpoints: public `GET /api/guild-plans`, admin `guild-plans`.
  - Community hosts: the host perk is the `community_host` plan row.
  - New gotchas:
    - Plan prices and benefits live in `guild_plans`, never in code. Benefits always come from the membership's own plan row.
    - Sold plans are immutable (DB trigger), and edits create versions.
    - Going on sale is an admin action.
    - The ₹1,000 cap is enforced by `applyGuildPathSeats`.
  - Price-pipeline gotcha: names `src/lib/guild-pricing.ts` and the parity test.
  - Guild-status contract: gains `replay_discount`.
- **Memory:** record the admin-editable plans decision.

## Tests

**Worker (`cd worker && npm test`):**
- **`guild-plans.test.ts` (new):**
  - Card lines for every seeded plan. Today's v1 Initiate reads "Flat 20% off every event (excluding REPLAY)" and "Flat 10% off for one tag along". Pathfinder reads "…for 2 events" and "Flat 50% off for REPLAY passes". Singular/plural forms.
  - Footnote: shared cap, mixed caps, all null.
  - `compareMemberships`: host < Initiate v1 < Initiate v2 < Adventurer < Pathfinder < Guildmaster; original Guildmaster (5) > new (4).
  - `addMonthsClamped`: 31 Jan + 1, 31 Mar + 1 → 30 Apr, 30 Nov + 3 → 28 Feb, leap year.
  - `adminPlanLabel`.
- **`guild.test.ts`:** host + new Initiate → new Initiate (the regression this plan exists to prevent). Host + Pathfinder → Pathfinder. Host grant and revive set the host perk plan.
- **`pricing.test.ts` `applyGuildPathSeats`:**
  - New Initiate: 1 seat → ₹0; 3 seats → own seat free, 2 at full price.
  - Adventurer, 3 seats → 2 free. Pathfinder, 3 seats → all free (any mix), and with 1 remaining → 2 free.
  - Original Guildmaster with 5 remaining → 6 free.
  - Original Initiate and host perk: same totals as today's branch, including `existingSeats = 1`.
  - Cap: ₹1,400 seat → ₹400 own seat and ₹400 tag-along; ₹1,000 seat → free; no cap → free.
  - `existingSeats > 0` → own seat at full price.
- **Parity tests (new):**
  - `pricing` vs `../../src/lib/guild-pricing.ts`.
  - `planBenefitLines` vs `../../admin/src/lib/guildPlan.ts`.
  - If vitest's root blocks those imports, move the cases to shared JSON fixtures asserted in each package.
- **`guild-purchase.test.ts` (new):**
  - `plan_id` + matching price → row with `plan_id`, amount net of credits, correct term.
  - Price mismatch or off-sale plan → 409 `plan_changed` with the current plan.
  - `tier` only → the on-sale version; a family with nothing on sale → 400.
  - Response carries `amount` and `expires_at`.
- **`guild-plans-public.test.ts` (new):** only on-sale member plans, in family order; no audit columns; cache header.
- **`admin/guild-plans.test.ts` (new):**
  - Validation messages.
  - Sold-and-terms-changed calls the RPC and reports `created_new_version`.
  - Display-only edits stay in place.
  - Put on sale / take off sale.
  - Delete is refused for sold versions.
  - Host perk is refused.
- **`register.test.ts`, `register-replay-pass.test.ts`, `admin/register-manual*.test.ts`:**
  - `guild_member_id` is written, and tag-alongs increment on that row.
  - A Pathfinder is priced as above, and register-manual no longer gives it 5.
  - A REPLAY pass covers the ₹400 remainder but never a free own seat.
  - A host is still charged 20%.
- **`cancel.test.ts`:** refunds go to `guild_member_id`; the legacy fallback covers `pathfinder`.
- **Others:** `guild-status.test.ts` (`replay_discount` for Pathfinder, original Adventurer, host); a new `lookup-phone` test (`benefits` and legacy fields per plan); `mcp/info-tools.test.ts`; `mcp/write-tools.test.ts`; `admin/guild-members.test.ts` (PATCH by `plan_id`, host lock); `admin/export-guild.test.ts`; `admin/community-hosts.test.ts`; `email-templates.test.ts` (pathfinder, "1 month").

**SQL:** the trigger and RPC cases in Part A, on a local Supabase or a branch.

**Admin (`cd admin && npm test && npm run build`):**
- `GuildPlans.test.tsx`: renders families, drafts, the older-versions section and the host card; confirmation copy for new-version saves and take-off-sale.
- `GuildPlanDrawer.test.tsx`: validation messages, the live preview updating, the save button label changing when a plan is sold.
- `guildTerm.test.ts`: months from the plan, clamping.
- `GuildList.test.tsx`, `CommunityHosts.test.tsx`.

**Site:**
- `npm run build`.
- In the browser pane, run `/guild-path` at 375, 768 and 1280 widths through `design-jury`, with 3 and 4 plans on sale, plus the skeleton and failure states.
- The purchase flow, including a forced `plan_changed`.
- The registration form with a mocked lookup per plan, using the fetch-mock trick in memory `reference_admin_mobile_verification`.
- `curl -H 'Accept: text/markdown'` on `/guild-path` after deploy.

## Rollout (Siddhant runs migrations, `wrangler`, merges and the on-sale switch; Claude writes code and checks)

Each step is safe on its own if the next one is delayed.

0. **Pre-flight.** Both repos clean, with all tests green. SQL cases pass locally. Run `supabase migration list --linked` for BGC, and check REPLAY's migration list. Note the BGC and REPLAY worker versions (`npx wrangler deployments status`) as `V_PRE`. Confirm `Code.gs` (B16).
1. **REPLAY (PR R):** migration, then worker deploy, then merge. Safe alone: until BGC sends `replay_discount` it prices exactly as today.
2. **BGC migration 029.** Safe alone: the old worker never sets `plan_id`, and the insert trigger fills it with the version-1 plan on sale, so it charges what it already charges. **Don't change a membership's tier in the admin tool between steps 2 and 3.** The old admin sends `tier` without `plan_id`, and the FK will refuse it.
3. **BGC PR 1:** merge (Pages rebuilds an unchanged site), then `cd worker && npx wrangler deploy`.
   - **Expected behaviour:** today's plans and prices. The only differences are the ₹1,000 cap, which no current event reaches, and correct host ranking.
   - **Smoke tests:**
     - `GET /api/guild-plans` returns the three current plans.
     - `/api/guild-status` for an original Guildmaster → `replay_discount {100, null}`; for a host → `{20, null}`.
     - `/api/lookup-phone` for a host → "Community host perk", `discount: '20'`.
     - REPLAY's preview for an original Guildmaster is still free.
4. **BGC PR 2:** merge. The site and admin now read plans from the worker: `/guild-path` shows the three current plans from the database, and the admin shows Plans & prices. **No price mismatch is possible, because nothing has changed price yet.** Verify `/guild-path`, the registration form, the admin Guild list and drawer, and the Plans page on mobile.
5. **Go live: Siddhant, in admin → Guild → Plans & prices.**
   - Open each of the four drafts and check the preview.
   - Put Initiate, Adventurer, Pathfinder and Guildmaster on sale. Each one takes its old version off sale.
   - **Smoke:** within a minute `/guild-path` shows the four new cards. Buy Pathfinder on Siddhant's own number: ₹4,999 less credits, expiry +6 months, the email says "6 months". Then cancel that membership in admin.
6. **Announce:** WhatsApp, Instagram, and any Meta ad copy mentioning ₹600 / ₹2,000 / ₹8,000 or "exclusive events". Outside this repo.

**Rollback:**
- **Prices or plans:** put the old versions back on sale on the Plans page. Instant, no deploy.
- **Worker code:** `npx wrangler rollback` to `V_PRE`. The schema is compatible: the insert trigger keeps old-code purchases working. But the old code ignores plans, so new Initiates drop to 20%, Pathfinders get no discount, and the cap disappears. Hours, not days, and comp by hand meanwhile.
- **Site and admin:** roll back in the Pages dashboard. An old `/guild-path` shows its own copy-pasted plans, so put the old versions back on sale first so the worker charges what that page shows.
- **REPLAY:** its own rollback, which loses only Pathfinder support.
- The migration doesn't need reversing.

## Assumptions I defaulted (say if any is wrong)

- **A1. REPLAY discounts** apply to the member's first REPLAY ticket only (today's rule), on any pass type including the multi-day pass. **No ₹1,000 cap at REPLAY**, though each plan has an optional "up to ₹…" REPLAY limit an admin can set.
- **A2. Host perk at REPLAY** stays at 20% (original Initiate terms).
- **A3. Guild-only events** remain a per-event switch (used once so far), and any active membership, the host perk included, still qualifies. They are just no longer advertised. To advertise them for a plan, put it in that plan's extra benefit line.
- **A4. Tag-along copy** keeps "for N events", although all N can go to one event.
- **A5. Badges:** Adventurer "Recommended", Guildmaster "Best Value", Pathfinder none. Editable on the Plans page anyway.
- **A6. Plan names stay fixed per family.** Admins change numbers, not names, so emails, exports, finance lines and REPLAY labels stay consistent. A sale is a price change.

## Follow-ups (not in this change)

- **Editable host perk.** It needs an "applies to all N hosts immediately" flow: unlike sold plans, the perk should change for everyone at once, not version.
- Remove REPLAY's edition `adventurer_cap` and its admin field after 2027-01-15.
- **Extend on renewal:** with monthly Initiate, buying again before expiry should start the day after the current term ends, not today.
- Make tag-along consumption atomic (an RPC with `plus_ones_used + n <= allowance`). Today it is read-then-write, a pre-existing race.
- **Scheduled price changes** ("put this version on sale on 1 Jan"), if sales become a habit.
