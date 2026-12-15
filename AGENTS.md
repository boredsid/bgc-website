# BGC Website

Board Game Company — Bangalore's board gaming community. Public site + admin tool + API worker.

## Stack

- **Astro 5** (static, with `@astrojs/sitemap`) + **React 19** islands
- **Tailwind CSS 4** (CSS-based config in `src/styles/global.css`)
- **Supabase** Postgres + RLS — project ref `yhgtwqdsnrslcgdvmunz`
- **Cloudflare Pages** (site, auto-deploys on push to `main`)
- **Cloudflare Workers** (API at `api.boardgamecompany.in`, deployed manually)
- **Cloudflare Access** gates admin tool + admin API (JWT verified in worker)

## Three deployables

| Path | What | Deploy |
|---|---|---|
| `./` | Public Astro site → `boardgamecompany.in` | Push to GitHub |
| `./admin/` | Vite + React + shadcn admin tool → `admin.boardgamecompany.in` | Push to GitHub (Pages builds it) |
| `./worker/` | Cloudflare Worker API → `api.boardgamecompany.in` | `cd worker && npx wrangler deploy` |

Browser reads public `games` / `events` directly from Supabase via anon key + RLS. Anything sensitive (lookup, register, credits, admin) goes through the worker which holds the service-role key.

## Layout

- `src/pages/` — public site routes (Astro)
- `src/components/` — public React islands + Astro partials
- `src/lib/` — `supabase.ts`, `types.ts`, `guild-tiers.ts`, `source.ts` (UTM/source attribution via sessionStorage)
- `worker/src/` — root handlers + `worker/src/admin/` (admin endpoints) + `*.test.ts` (Vitest)
- `admin/src/` — admin SPA, separate package, shadcn-based
- `supabase/migrations/` — `001`–`029` (initial schema, guild_path rename, source attribution, price_includes, plus_ones, cancelled status, user_credits, leads, llm_notes, user_promos, guild_path_exclusive, guest admins, waitlist fields, Demon's Draft submissions, corporate events, externally managed registrations, finance ledger, all-day/multi-day events, REPLAY pass perk, community hosts, REPLAY pass claims, Google Photos albums, finance account types, tournament manager, multi-format tournament expansion, registration email status, multi-company corporate events)
  - **New-table grants (from migration `014`+):** Supabase stops auto-exposing `public` tables to the Data API for this project on **2026-10-30**. After that, any new `public` table is invisible to PostgREST until granted — this hits the **worker (`service_role`) too**, not just public `anon` reads. So every new-table migration must include: `grant all on public.<table> to authenticated, service_role;` plus `grant select on public.<table> to anon;` only if the browser reads it directly (pair with RLS). Existing tables keep their grants; no backfill needed.
- `docs/superpowers/specs/` — design specs + implementation plans

## Supabase tables

| Table | Public read | Notes |
|---|---|---|
| `games` | yes | Library, ~200 games. `owned_by` / `currently_with` are internal — never expose to public site |
| `events` | yes (published only via RLS) | `custom_questions` JSONB drives dynamic registration fields. `guild_path_exclusive` gates public registration to active Guild Path members (worker-enforced). `google_photos_url` puts the event's album on `/photos` |
| `users` | no | All registrants ever. `is_community_host` flags people who run sessions for the community |
| `guild_path_members` | no | Membership tiers + expiry (renamed from `guild_members` in migration 002). `never_expires` marks a community host's free Initiate membership; a user can hold several active rows at once |
| `registrations` | no | Spots are summed by `seats` on confirmed rows, not row counts. `is_community_host` marks a free host seat |
| `user_credits` | no | Credit ledger; auto-applied on registration/purchase, idempotent |
| `leads` | no | Partial registration capture (phone+event); auto-converted on registration; admin-managed via `/api/admin/leads*` |
| `user_promos` | no | One-time free-registration grants; apply before guild discounts and credits |
| `event_guest_admins` | no | Event-scoped, time-bound access for collaboration partners |
| `corporate_events` | yes (published only via RLS) | Display-only B2B showcase records; no registration/capacity logic. `companies` JSONB (`[{name, logo_url}]`, migration 029) is the source of truth; a trigger derives `company_name` ("A × B") and `logo_url` (first logo) from it — never write those two directly. `/corporate` shows logos only in the company wall (one tile per company across events) and hides event dates. Logos uploaded in admin go to the `corporate-logos` bucket; the backfilled ones live in `public/corporate-logos/` |
| `dd_submissions` | no | Demon's Draft contest submissions |
| `finance_accounts` | no | Private cash-holding locations, typed `person`, `organisation` (e.g. BGC's own account), or `other`; one active account can be the guest-confirmation default |
| `finance_categories` | no | Private income/expense categories; transfers deliberately have no category |
| `finance_transactions` | no | Private cash-basis ledger with linked source keys, soft voids, and account movement |
| `finance_import_batches` | no | Private CSV import audit and duplicate-file protection |
| `finance_transaction_history` | no | Append-only audit snapshots for finance transaction changes |
| `replay_pass_claims` | no | Which REPLAY pass numbers have spent their free seat on which event; unique on (event_id, phone) |
| `tournaments` | no | Event-attached tournaments (`format`: `tabletop_tour`, `single_game_open`, `round_robin`, `king_of_the_hill`, `open_play`, `knockout`), format-specific config JSONB, schedule metrics, and `is_public` flag powering `/leaderboard` |
| `tournament_games` | no | Games selected from `games` for a tournament with copy count (`copies`), `min_players` (≥ 2), `max_players`, and 5-type `scoring_type` |
| `tournament_players` | no | Tournament roster imported from `registrations` (expanding `seats > 1` into editable placeholders) or added as `walk_in`, linked to `users(id)` when known, with optional manual `seed` |
| `tournament_rounds` | no | Generated or logged tournament rounds (`round_number`, `status`, nullable `meta` JSONB for round labels, byes, waves, bracket phases) |
| `tournament_tables` | no | Table/match assignments per round (`table_number`, `copy_number`, `scored_at`/`scored_by`, nullable `meta` JSONB for hill/movement tags and bracket graph links) |
| `tournament_table_players` | no | Seated players per table (`unique (round_id, player_id)`), storing raw scoring inputs plus computed `effective_vp`, `table_rank`, `bonus_awarded`, and `round_score` |

## Worker endpoints

**Public:** `POST /api/lookup-phone`, `POST /api/replay-pass-check`, `POST /api/register`, `GET /api/event-spots/:id`, `POST /api/guild-purchase`, `POST /api/lead`, `POST /api/waitlist`, `POST /api/guild-status`, `GET /api/event-photos*`, `GET /api/leaderboard*`, `POST /api/dd-submit`

`POST /api/guild-status` is not really public: it's the machine-to-machine endpoint REPLAY calls, gated by the shared `REPLAY_TO_BGC_SECRET` bearer token. The reverse direction (this worker asking REPLAY about passes) lives in `worker/src/replay-client.ts`.

**Admin** (gated by Cloudflare Access JWT + `ADMIN_EMAILS` allowlist, all under `/api/admin/`): `whoami`, `summary`, `search`, `log`, `lookup-phone`, `cancel-registration`, `events` (CRUD), `games` (CRUD + `export`, `owners-summary`), `registrations` (list/get/update + `manual` + `export`), `guild-members` (CRUD + `export`), `users` (list/get/update + credit adjustment + `community-host` toggle), `community-hosts` (list + create), `leads` (list + patch junk + `export`), `promos` (CRUD), `corporate-events` (CRUD + logo upload), `finance` (summary/bootstrap, accounts/categories, transaction CRUD/void/restore, import/export), `tournaments` (CRUD, games/players management & registration sync, manual seeding, upfront & round-by-round schedule generation + undo last round, Open Play ad-hoc table logging/deletion, unscored player swaps, 5-type table score entry/clear, format-aware CSV export).

**MCP:** `POST /mcp` is a public, unauthenticated Streamable HTTP server in `worker/src/mcp/`. It deliberately has no cancellation tools. Write tools must call the existing request handlers rather than reimplement pricing/credits. If a post-success amount lookup fails, return an unknown amount with guidance instead of implying nothing is due or retrying the write. Duplicate event registrations require explicit user confirmation through `confirm_additional: true`.

Routing is a flat `if/else` chain in `worker/src/index.ts` — add new endpoints there.

## Environment

**Astro** (`.env.local` for dev, Cloudflare Pages env vars for prod):
- `PUBLIC_SUPABASE_URL`, `PUBLIC_SUPABASE_ANON_KEY`
- `PUBLIC_WORKER_URL` (e.g. `https://api.boardgamecompany.in`)
- `PUBLIC_UPI_ID` (read by `UpiPaymentBlock.tsx`)

**Worker** (`worker/wrangler.toml` `[vars]` for non-secret, `wrangler secret put` for secret):
- vars: `SUPABASE_URL`, `UPI_ID`, `BGC_SITE_URL`, `CF_ACCESS_TEAM_DOMAIN`, `CF_ACCESS_AUD`, `ENVIRONMENT`
- secrets: `SUPABASE_SERVICE_KEY`, `APPS_SCRIPT_URL`, `APPS_SCRIPT_SECRET`, `ADMIN_EMAILS`, `RESEND_API_KEY`, `EMAIL_PROVIDER`

Email is moving from a Google Apps Script webhook to Resend (plan: `docs/superpowers/plans/2026-10-23-resend-email.md`). The `EMAIL_PROVIDER` secret picks the sender: `resend` renders the email in the worker and sends it through Resend from `hello@boardgamecompany.in`, falling back to the Apps Script if Resend fails; unset means the Apps Script (`APPS_SCRIPT_URL`, with `APPS_SCRIPT_SECRET` sent in the request body), which sends from `boardgamecompany2024@gmail.com`. See the Email gotcha below.

## Development

```bash
npm run dev                       # Astro on :4321
cd worker && npm run dev          # Worker on :8787
cd worker && npm test             # Vitest (cancel, credits, access-auth)
cd admin && npm run dev           # Admin SPA
cd admin && npm test
```

## Deployment

- **Site / admin:** push to `main` → Cloudflare Pages auto-deploys (separate Pages projects). Pages runs the build itself; `admin/dist` is gitignored and never committed. `cd admin && npm run build` is only a local pre-flight check that it compiles.
- **Worker:** `cd worker && npx wrangler deploy` (manual — does NOT auto-deploy on push)
- After changing Pages env vars, retry/redeploy from the dashboard for them to take effect

## Design

Orange Energy palette — primary `#F47B20`, bg `#FFF8F0`, secondary `#1A1A1A`, accent `#4A9B8E`, highlight `#FFD166`. Fonts: Space Grotesk (headers), Inter (body). Logo at `public/bgc-logo.png`.

Admin tool uses shadcn defaults and is operated by non-coders, often on mobile. Prefer structured forms, plain-English validation with suggested fixes, smart defaults, autofill, phone-first lookups, and single-tap actions. Avoid raw JSON, technical IDs/slugs in labels, and unnecessary typing; confirm destructive actions with their concrete consequences.

## Gotchas

- Astro build runs without `.env.local` access for some imports — `src/lib/supabase.ts` has fallback values so `astro build` doesn't crash; React islands use the real values at runtime.
- Supabase URLs use the dashboard project ref (`https://<project-ref>.supabase.co`); never guess a URL from the project name. A wrong URL can fail without a useful error.
- `games.owned_by` and `games.currently_with` are internal — never surface in public components.
- Event spot capacity = sum of `seats` across confirmed registrations, not row count. Per-option capacity uses the same weighting.
- Differential option pricing lives in `worker/src/pricing.ts`: if any selected radio/select option has a defined `price` (including `0`), the sum of selected priced options replaces the event base price per seat. Keep its hand-copied mirror in `src/components/RegistrationForm.tsx` synchronized with the worker helper.
- `user_credits` is applied automatically on registration / guild purchase. Cancellation credits the user back; the credit logic is idempotent (see `worker/src/credits.ts` + tests).
- Positive registration/Guild payments require a finance account, payment date, and method when a full admin confirms them. Database triggers post the linked income atomically using `registration:<id>` / `guild:<id>` source keys. Cancellation credit keeps the original cash transaction; confirmed/paid → pending voids it as a correction.
- Finance migration 019 must be applied before deploying finance-aware Worker/admin code. Run `supabase migration list --linked` first and use the controlled migration path when remote timestamp IDs do not match local numeric IDs.
- Admin API is double-gated: Cloudflare Access JWT (`verifyAccessJwt` in `worker/src/access-auth.ts`) **and** email allowlist (`ADMIN_EMAILS`). Adding an admin = updating the secret + the Cloudflare Access policy.
- Guest-admin access is also double-gated: a Worker-managed Cloudflare Access group provides the coarse edge gate, while the worker re-checks event scope and expiry on every request. Do not rely on the Access group alone.
- Event timing has three shapes: single slot (`date` only), all day (`is_all_day`, no meaningful clock time), and multi-day (`end_date` on a later day). **Never filter upcoming/past on `date`** — use the trigger-maintained `ends_at` column (migration 020), or an event part-way through its run drops off the calendar at its start time. `ends_at` is derived; clients must not write it. Display formatting lives in `src/lib/event-date.ts` with a hand-copied mirror in `admin/src/lib/eventDate.ts` — keep them in sync. Both pin rendering to `Asia/Kolkata`, since every event is at a Bangalore venue; admin *editing* goes through `admin/src/lib/ist.ts` so a form filled in from another timezone still writes venue time. Confirmation emails format dates with their own copy, `formatEventWhen` in `worker/src/email-templates.ts`, which matches the legacy Apps Script byte for byte; while the Apps Script is still a sender, change it too (`docs/event-timing-apps-script-snippet.md`).
- **The Photos page has two sources.** Google Drive event folders (named `Event Name M/D/YYYY` under `EVENT_PHOTOS_FOLDER_ID`) and, since migration 024, any published event with a `google_photos_url`. `GET /api/event-photos` merges both newest-first; Drive entries carry `folderId`, Google Photos entries carry `eventId`, and `?event=` takes either, so old Drive links keep working. Google Photos has **no API** for reading an album someone else shared, so `worker/src/google-photos.ts` reads the album's public share page and follows its own `batchexecute` pagination — an undocumented format that can change without notice. Every step fails soft: a failed album read returns 502 and the page offers the album link, a failed later page returns what it has with `complete: false`, and a failed event lookup still serves the Drive list (uncached). Only link-shared albums (`photos.app.goo.gl/…` or `photos.google.com/share/…?key=…`) can be read; the owner's `photos.google.com/album/…` address is rejected with a fix. Google Photos videos can't be embedded, so they open on Google Photos. `lh3` images send no CORS headers, so native sharing goes through `GET /api/event-photos/google-image/:token`. Each album card shows a cover from `GET /api/event-photos/cover/{folder|google}/:id`: a Google Photos album uses the cover its owner set in Google Photos (read from the share page's `og:image`); a Drive folder uses a photo or video whose name starts with `cover` (e.g. `cover - IMG_1234.jpg`), else a landscape shot from the middle of the event by capture time (`pickDriveCover`). A 404 leaves the card on its gradient. A Drive album includes photos in its subfolders at any depth (e.g. one folder per photographer), walked by `listAlbumMedia` and capped at 40 folders per album.
- `/pay` is intentionally excluded from the sitemap (see `astro.config.mjs`).
- **Markdown for agents.** A request with `Accept: text/markdown` gets the page as markdown; browsers still get HTML. `src/integrations/markdown-pages.ts` writes an `index.md` beside every built `index.html` (`<main>` + footer only), and the Pages Function `functions/_middleware.ts` serves it. `/calendar` and `/library` are rendered live from Supabase instead (`src/lib/agent-markdown.ts`, reading `PUBLIC_SUPABASE_*` from the Pages env), with the built copy as fallback. `public/_routes.json` keeps static assets and the `_redirects` paths out of the function — add new public files or redirects there too. Cloudflare's own zone toggle for this needs a Pro plan; the site is on Free. The `Content-Signal` header the function sends must match `public/robots.txt`.
- **API catalog** (RFC 9727): `public/.well-known/api-catalog` points agents at `public/openapi.json`, a hand-written spec of the worker's agent-safe endpoints only — `/mcp`, `event-spots`, `event-photos`, and `leaderboard` reads. Registration is deliberately left to MCP (it enforces the duplicate-booking confirmation), and `lookup-phone` is left out because it returns names and emails. Update the spec when those endpoints' responses change. Their content types come from `public/_headers`, which only applies because both paths are excluded in `_routes.json`.
- **MCP Server Card** (SEP-2127, still a draft): `public/.well-known/mcp/server-card.json` describes the MCP server, and `public/.well-known/ai-catalog.json` points to it. The card follows the v1 schema (`name`, `version`, `remotes`, …) and also carries the older `serverInfo` / `transport` / `capabilities` fields that discovery scanners still check. It is static, so when `SERVER_INFO` or `SUPPORTED_VERSIONS` in `worker/src/mcp/protocol.ts` change, update the card too.
- `*.workers.dev` URLs are blocked by some browser privacy extensions / Firefox ETP — that's why the worker is on the custom `api.boardgamecompany.in` domain. Always use that URL.
- Events can only be **deleted** while they are still a draft that hasn't happened: `is_published` false, `ends_at` in the future, no `registrations` rows, no `finance_transactions` linked, and no `tournaments` attached. The guard lives in `getEventDeletability` (`worker/src/admin/events.ts`) and runs twice — once to tell the admin editor whether to offer the option, and again inside `DELETE /api/admin/events/:id` so a stale form can't slip past it. `leads` and `event_guest_admins` cascade away with the event; guest admins deleted this way trigger a Cloudflare Access group re-sync.
- **Tournaments & `/leaderboard`** (migrations 026–027): Full-admin only (`worker/src/admin/tournaments.ts`, engines in `worker/src/tournaments/`). Format plugins live under `worker/src/tournaments/formats/` (`tabletop_tour`, `single_game_open`, `round_robin`, `king_of_the_hill`, `open_play`, `knockout`), supporting `upfront`, `round_by_round`, and `ad_hoc` scheduling modes, 5 scoring types (`individual_vp`, `individual_rank`, `single_winner`, `team_vp`, `team_win_loss`) with fractional tie ranks and an epsilon-guarded breakaway bonus (`vp * n + 1e-9 >= mul * sum_vp` when `sum_vp > 0`), plus format-specific scoring (Round Robin Match Points, Open Play Win Points, Knockout cutoff tiebreakers) and standings. Keep `admin/src/lib/tournaments.ts`'s `previewTableScores` hand-synced with `worker/src/tournaments/scoring.ts` and format plugins. Multi-row writes (schedule generation, round appending, undo last round, Open Play logging/deletion, bulk seeding, table scoring/clearing, config recomputation, cross-table player swaps) run through `security definer` Postgres RPCs locked top-down on `tournaments`. Round-by-round formats guard earlier rounds (`409 downstream_round_exists`) once a dependent next round exists; admins step back with "Undo Last Round". The public `/leaderboard` page (`src/pages/leaderboard.astro`, `src/components/Leaderboard.tsx`, `src/components/LeaderboardBracket.tsx`) reads from `GET /api/leaderboard` / `GET /api/leaderboard/:id` (`worker/src/leaderboard.ts`, strictly zero PII, `Cache-Control: no-store`), exposing tournaments with `is_public = true` in `scheduled`, `in_progress`, or `completed` status alongside sanitized `format_meta`, round/table `meta`, and byes. Apply migration `027_tournament_formats.sql` before deploying multi-format Worker/admin code.
- Events can be flagged `replay_pass_free` (migration 021). Pass ownership lives in the **REPLAY** Supabase project, so the worker asks REPLAY at registration time via `POST https://api.replaycon.in/api/pass-status` (`worker/src/replay-client.ts`, same shared `REPLAY_TO_BGC_SECRET`). Only *confirmed* registrations for the latest REPLAY edition count. The call fails closed: a REPLAY outage means no discount, never a failed registration.
- **The perk covers any attendee, not just the purchaser** (migration 023). A booking may name a phone number per extra seat (`companion_phones`), and every number holding a pass covers its own seat. One pass is one free seat *per event*, whoever's booking it turns up in — enforced by the unique index on `replay_pass_claims (event_id, phone)`, not by application logic. Because of that the claims are staked **before** the registration row exists (the index settles two bookings racing for the same number, and only then is the price knowable), then adopted via `registration_id`; every path out between staking and insert has to release them, and cancelling a registration releases its claims. The purchaser's own pass is one candidate among the rest, skipped when they already hold seats for the event or when the Guild Path just made their own seat free. `POST /api/replay-pass-check` is the advisory per-number check the two forms use while typing; it deliberately answers less than `/api/lookup-phone`, since the person is entering someone else's number.
- **Community hosts** (migration 022) are people who keep running BGC sessions. Three moving parts: `users.is_community_host` flags them, a free `guild_path_members` row (tier `initiate`, `amount` 0, `source` `community_host`, `never_expires` true) gives them a Guild Path floor that never lapses, and `registrations.is_community_host` marks a free host seat. A host seat consumes capacity and must answer the event's required custom questions, but skips the entire price pipeline — no Guild discount, REPLAY pass, promo, or credits are spent, and `amount`/`total_amount` of 0 keeps both finance triggers out of it. Only full admins can create host seats; the guest-admin path rejects `is_community_host` outright.
- Because a host can also buy an upgrade, **a user can now hold more than one active membership**. Never take "the latest-expiring paid row" as the membership in force — use `getActiveMembership` in `worker/src/guild.ts`, which ranks by tier first and expiry second. A never-expiring membership carries the `NEVER_EXPIRES_DATE` sentinel (`2999-12-31`) so every existing `expires_at >= today` filter keeps working untouched; `never_expires` is what UI and exports read, so nobody is shown a year-2999 date. Anything that resolves a membership by recency (e.g. the plus-ones refund in `worker/src/cancel.ts`) must also filter on tier.
- **Nobody registers for two events that start at the same moment.** `findEventClash` (`worker/src/event-clash.ts`) matches on **exact `date` equality**, not overlap — a 15:00 and an 18:00 on the same day are two things one person can do — and on the **phone**, not `user_id`, so a second booking under a fresh name on the same number is still caught. Unpublished events count. Three callers: `/api/register` refuses with 409 `time_clash`, `/api/lookup-phone` returns `clashing_event` so the form can say so before anything is typed, and manual registration warns with `clash_detected` that an admin waves through with `allow_clash` (same shape as `allow_overbook`, and the two overrides accumulate across confirmations). MCP inherits the refusal through `handleRegister`.
- The registration price pipeline runs in a fixed order — effective seat price → Guild Path → REPLAY passes → giveaway promo → credits — and is implemented three times: `worker/src/register.ts`, `worker/src/admin/register-manual.ts`, and the display mirror in `src/components/RegistrationForm.tsx`. Shared steps live in `worker/src/pricing.ts`; the frontend copy must be hand-synced. `applyReplayPassSeats` only zeroes seats — who is eligible, and how many passes were actually claimed, is each caller's job.
- **Email.** Every send runs in `ctx.waitUntil`, so a failure never reaches the customer or the admin — it only shows in Workers Logs (console output only, kept 3 days) and, for Resend, its dashboard. The templates are ported from the Apps Script into `worker/src/email-templates.ts` and must stay byte-for-byte the same as the script's while both can send: **change both or neither** until the Apps Script is retired. Behaviour lives in `worker/src/email.ts` (provider switch, fallback with a 12s deadline so it fits the 30s `waitUntil` window) and `worker/src/resend.ts` (4s attempts with one `Idempotency-Key` per email; one retry for timeouts, 429 and 5xx, plus a third attempt only when Resend says an earlier one is still in flight, so a slow first attempt isn't sent twice; a required `User-Agent` header — Resend answers 403 without one). Apps Script and Resend error text is redacted before logging, since it can quote the recipient. A fallback after an unclear Resend failure is logged as `possible duplicate`: a duplicate is preferred to a lost email. **Rolling back:** clear the switch first (`wrangler secret delete EMAIL_PROVIDER`), and only then `wrangler rollback` if the code itself is at fault — a rollback first blocks secret changes until the next deploy and can bring back an old `EMAIL_PROVIDER`. Resend's DNS records are `resend._domainkey` and the `send` subdomain only; never enable Resend Inbound, which adds a root MX and takes over `hello@` mail. Test a real send with the gated `worker/src/email.live.test.ts` (its header shows the command).
