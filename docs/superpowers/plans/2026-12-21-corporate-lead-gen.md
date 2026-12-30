# Corporate lead generation — plan

**Date:** 2026-12-21
**Goal:** Fill January–March 2027 (offsite and kickoff season, new budgets) with corporate bookings.

Today `/corporate` has WhatsApp, email and a deck PDF, but records nothing: we never learn who looked, how big their team is, or where they came from. Three tracks fix that and start the pipeline.

---

## Track 1 — Warm leads from our own registrants

People who already play at BGC, and companies that already booked, are the warmest way in.

**What the data showed (2026-12-21):** the work-email idea doesn't work here. Of 787 users, only 5 registered with a real company domain (Zolives, Shortloop, Put The Player First, Unbothered Agency, Justdial), one person each; everyone else uses Gmail. So Track 1 becomes:

1. **Past clients** (7 events, 2025-09 → 2026-08): Peak XV (×2), General Catalyst × Untitled Ventures, Together Fund, Nurix AI, Basecamp × Wispr Flow, Basecamp × Elevation Capital × The Product Folks. Ask for a repeat booking and a referral. Peak XV's last one was Dec 2025, so it's been a year.
2. **Regulars as champions**: 67 people have 3+ confirmed bookings (52 of them in the last 90 days; 38 have 5+). We don't know where they work, so we ask: one personal WhatsApp from Siddhant — "does your company do team events? If your team books with us, you get [reward]."
3. **The 5 work-email registrants**: same ask, naming their company.
4. **Google Sheet "BGC corporate pipeline"**, one tab per source:
   - `Past clients`: company, last event, contact, status, next step, notes
   - `Regulars`: name, bookings, last event, host?, WhatsApp link, workplace (filled from replies), status, notes
   - `Outbound`: filled in Track 3
   - Status values: `Not contacted` → `Reached out` → `Talking` → `Proposal sent` → `Booked` / `Not now`

**Sheet:** [BGC corporate pipeline](https://docs.google.com/spreadsheets/d/1YA_Lwy-71XFWWuf2FWSrotZwWOe8qxi6Yl0mww0E-oU/edit) (Siddhant's Drive, private): `Past clients` (9 companies), `Regulars` (69 people with WhatsApp links), `Data Sources`. Built 2026-12-21.

**Open decision:** the referral reward for regulars (e.g. store credit, a free Guild Path month, or a % of the booking).

**Pattern worth using in Track 3:** most past clients are VC firms and their portfolio companies. VC platform/community teams run founder and portfolio events all year, and each one is a route to dozens of funded startups.

**Privacy:** the sheet stays in Siddhant's own Google account. Champions get one personal ask, not a marketing sequence.

---

## Track 2 — Corporate enquiry form on `/corporate`

Capture every interested visitor with enough detail to quote, and know which outreach brought them.

### Database — `supabase/migrations/043_corporate_enquiries.sql`

`corporate_enquiries` (Worker-only):

| column | type | notes |
|---|---|---|
| `id` | uuid pk | |
| `name` | text not null | |
| `company` | text not null | |
| `email` | text not null | work email preferred, not enforced |
| `phone` | text not null | 10-digit, same sanitizer as registrations |
| `team_size` | int not null | 5–1000 |
| `preferred_month` | text | e.g. `2027-02`, or null = "not sure yet" |
| `venue` | text | `our_office` / `offsite_venue` / `need_venue` / `not_sure` |
| `budget_band` | text | `under_50k` / `50k_1l` / `1l_2l` / `over_2l` / `not_sure` (optional) |
| `message` | text | optional, ≤ 2,000 chars |
| `source` | text | from `bgc_source` (`?source=` on any page) |
| `user_agent` | text | |
| `status` | text | `new` / `contacted` / `proposal_sent` / `won` / `lost` / `junk`, default `new` |
| `admin_notes` | text | |
| `created_at`, `updated_at` | timestamptz | |

- RLS on, no policies; `grant all … to authenticated, service_role`; `revoke all … from anon` (AGENTS.md new-table rule).
- PII-free `analytics.corporate_enquiries` view (company, team size, month, venue, budget, source, status, dates — no name/email/phone) + Ask AI context entry, so "how many enquiries came from outreach?" works.

### Worker

- `POST /api/corporate-enquiry` (`worker/src/corporate-enquiry.ts`): validate, per-isolate double-submit guard, insert, then in `ctx.waitUntil`:
  - **Admin alert** to `ADMIN_EMAILS`: company, size, month, venue, budget, message, one-tap WhatsApp + email links.
  - **Acknowledgement** to the enquirer: "Thanks — we'll reply within one working day", with the deck link.
- Admin: `GET /api/admin/corporate-enquiries`, `PATCH /api/admin/corporate-enquiries/:id` (status, admin notes). Full admins only.
- Vitest for validation, insert, and both emails.

### Site

- `src/components/CorporateEnquiryForm.tsx` island on `/corporate`, between "How it works" and past events, anchored `#plan`.
- Hero primary CTA becomes "Plan your event →" (scrolls to `#plan`); WhatsApp stays alongside for people who prefer it.
- Phone-first, few fields, chips for venue/budget, month picker with "Not sure yet". Plain-English errors.
- Success state: "Got it — we'll WhatsApp you within one working day" + deck link.

### Admin

- **Events → Corporate enquiries** (`/events/corporate/enquiries`, also linked from Corporate showcase): newest first, filters for Open / Booked / Not going ahead / Junk, one-tap WhatsApp (pre-filled), call and email, stage dropdown, notes. Header shows the count of `new`.

### Built (2026-12-21, not yet deployed)

- Migration `043_corporate_enquiries.sql`; Worker `corporate-enquiry.ts`, `admin/corporate-enquiries.ts`, two new emails (alert with reply-to, thank-you with deck link); site form + `#plan` section, hero CTA now "Plan your event →"; admin page + sidebar link; Ask AI view, context and route.
- Team size accepted: 2–2,000. Month: this month to 24 months ahead, or "not sure yet". Honeypot field against bots.
- Tests: Worker 948 passing (incl. parity of labels across Worker/site/admin), admin 265 passing; admin and site builds pass. Form and admin page checked in the browser with the API mocked.

### Rollout

1. Apply migration 043 (check `supabase migration list --linked` first).
2. `cd worker && npx wrangler deploy`.
3. Push to `main` (site + admin).
4. Submit a test enquiry, check both emails and the admin tab, mark it `junk`.

---

## Track 3 — Outbound to new companies

1. **Research ~40 Bangalore targets** in three buckets, led by what has already worked:
   - **VC platform / community teams** in Bangalore not yet booked (like Peak XV, General Catalyst, Together Fund and Elevation): they run portfolio and founder events, and one yes can lead to many referrals
   - **Recently funded startups** (last 6–9 months), especially portfolio companies of funds we've worked with (like Nurix AI and Wispr Flow)
   - **Founder and product communities** (like The Product Folks / Basecamp) that host meetups
2. For each: company, why now (the trigger), team size, the right role to contact (People Ops / HR / Culture / Office Manager / Founder's office), a public contact route. Names only from public sources; no scraped personal emails.
3. Add to the `Outbound` tab.
4. **Draft emails as Gmail drafts** (not sent) from hello@: short, personal, one trigger-specific line, link to `/corporate?source=outreach-jan27` so enquiries are attributed. Siddhant reviews and sends from **Tue 5 Jan 2027**.
5. A one-line follow-up draft per target for ~1 week later.

### Done (2026-12-21)

- `Outbound` tab in the pipeline sheet: 34 targets. 17 Bengaluru startups that raised Oct–Dec 2026 (Spill Games, Astrobase and Mesa School are backed by past clients Elevation and Peak XV), 9 VC funds tied to those rounds, 8 communities and coworking spaces. Each row has why-now, who to contact (role, not a name), the template to use, the phrase to drop in, and a source link.
- Four template drafts in hello@ Gmail, no recipients: funded startup, VC fund, community/workspace, past client. Links carry `?source=outreach-jan27-startup`, `-vc`, `-community`, `-pastclient`, so the Corporate enquiries page shows which email worked.
- `Contact email` + `Email found on` columns: 18 of 34 targets publish a usable general inbox on their own site. Grievance, legal and recruitment addresses were skipped and no personal addresses guessed. The other 16 need LinkedIn or a site contact form.
- Still to do: find a named contact on LinkedIn where possible (a person beats a general inbox), then send from Tue 5 Jan 2027. Follow-up drafts not written yet.

---

## Order

1. Track 1 (read-only, fast) → sheet.
2. Track 2 built and tested locally → **deploy only after Siddhant says go**.
3. Track 3 research and drafts → Siddhant sends in the first week of January.

## Success measures (end of March 2027)

- Enquiries captured on `/corporate` (and by `source`)
- Warm companies contacted → replied → booked
- Outbound emails sent → replied → booked
