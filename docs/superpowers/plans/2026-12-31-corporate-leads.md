# Corporate: one tab, with inbound and outbound leads

**Date:** 2026-12-31
**Status:** Approved 2026-12-31 with every recommendation in section 2. Phase 1 is live since 31 December 2026 (migration 055, Worker, Admin), checked with a test enquiry through the real form. Still to do: move the sheet across after the 5 January send (section 4, Rollout, steps 5 and 6).
**Note:** this repo is public. Keep target companies, contacts and quotes out of this file.

## Goal

1. One **Corporate** item in the Admin menu instead of "Corporate showcase" and "Corporate enquiries".
2. "Enquiries" becomes **Leads**, covering companies that contact us (inbound) and companies we contact (outbound).
3. Nobody has to remember who to chase. Admin says who is due today.

## What we have today

Checked on 31 December 2026:

- **Enquiries:** the table holds one row, a release test marked as junk. No real enquiry has come through the form yet, so changing the structure puts no data at risk.
- **Outbound lives in a Google Sheet:** 47 target companies and 9 past clients, all "Not contacted". 27 of the 47 have an email address. The other 20 need LinkedIn or a contact form.
- **27 emails go out on Tue 5 January at 9am** through a scheduled task, which then marks those rows "Reached out" in the sheet. Follow-ups are planned for about a week later, so around **12 January**.
- **An enquiry can only be created by the website form.** Every field on that form is required in the database (phone, team size and so on), so a lead that arrives by WhatsApp, or a company we haven't spoken to yet, can't be saved.
- The enquiries page shows one large card per company. That is fine for 5 and unusable for 60.

---

## 1. How it works

### The Corporate tab

One menu item under Events, opening on Leads, with two tabs at the top in the same style as Library's Games / Owners:

- **Leads** (`/events/corporate`)
- **Showcase** (`/events/corporate/showcase`): today's page, unchanged

Old links, including the ones in alert emails already sent, go to the right place. The Events page also gets one Corporate row instead of two, with the count of new leads.

### The Leads list

```
Corporate                                   [+ Add lead]
[ Leads ] [ Showcase ]

[To do 6] [Not contacted 20] [In progress 24] [Booked 1] [Closed 5]
All · Inbound · Outbound                    Search…

Acme Robotics              Inbound            New
45 people · February 2027 · came 2 hours ago

Northwind Capital          Outbound     Contacted
Emailed 5 Jan · follow-up due today     [Log]
```

One short row per company; tapping it opens the lead.

| View | Shows |
|---|---|
| **To do** (opens first) | New inbound leads, then follow-ups due today or overdue |
| **Not contacted** | Outbound companies we haven't written to |
| **In progress** | Contacted, In conversation, Proposal sent |
| **Booked** | With event date and amount |
| **Closed** | Not going ahead, and junk |

Search covers company, contact name, email and phone.

### Stages

One set for both directions, so they can be compared:

**New → Contacted → In conversation → Proposal sent → Booked**, or **Not going ahead**, or **Junk**

- "In conversation" is new. For outbound, the step that matters is whether they replied, and today there is nowhere to record it.
- For an outbound lead, "New" reads "Not contacted".
- **Not going ahead** asks why: No reply, Not now, Budget, Went with someone else, Not a fit. "Not now" also asks when to try again, and the lead comes back to To do on that date.

### A lead

- **Who:** company, type (startup, VC fund, community, workspace, agency, other), contact name and role, phone, email, website.
- **What they want:** team size, month, venue, budget, and their message. All optional for outbound.
- **How it started:** inbound (website form, WhatsApp, email, Instagram, referral, met in person) or outbound (email, LinkedIn, WhatsApp, introduction), plus the campaign tag we already use in links.
- **Why them** (outbound): the reason for writing now, and the line to mention in the email. These come from the sheet.
- **Past client** badge, worked out from Showcase, with their last event.
- **WhatsApp, Call, Email** buttons as today, shown only when we have the details.
- **History:** every email, call, reply, note and stage change, with the date and who logged it. This replaces the single notes box.

### Logging and follow-ups

The buttons on a lead say what happened, and Admin works out the rest:

| Tap | Stage becomes | Next follow-up |
|---|---|---|
| **We wrote to them** | Contacted (if it was New) | In 7 days |
| **They replied** | In conversation | In 3 days |
| **Sent a proposal** (asks the amount) | Proposal sent | In 5 days |
| **Booked** (asks amount and event date) | Booked | None |
| **Close** (asks why) | Not going ahead | Only for "Not now" |
| **Add a note** | No change | No change |

- The follow-up date can always be changed. Each of these can be undone.
- Every lead in progress has a next date, so nothing goes quiet by accident.
- After the first message and two follow-ups with no reply, Admin suggests closing it as "No reply". It never closes one by itself.
- **Select several** in the list to log one message to all of them. Without this, the 27 follow-ups on 12 January would be 27 separate taps.

### Adding a lead by hand

**+ Add lead**: choose Inbound or Outbound, type the company, save. Everything else is optional. If the company is already there, Admin shows the existing lead before you save.

### When someone we emailed fills in the form

They shouldn't appear twice. The form joins the outbound lead when:

- the email or phone matches a lead that's still open, or
- the email's company domain matches an outbound lead that hasn't replied yet. Gmail and other free addresses don't count.

The lead moves to In conversation, due today, their answers are added, and it still counts as outbound because we started it. If we hadn't written to them yet, it becomes an ordinary new inbound lead. The alert email says "You wrote to them on 5 Jan". Leads that are booked or closed are left alone and a new lead is created, except "No reply" and "Not now", which reopen.

The form, its thank-you email and what the visitor sees don't change.

### Home → Needs you

- **New inbound leads:** one row each, as now.
- **Follow-ups due:** one row for all of them, e.g. "8 corporate follow-ups due", opening To do. One row each would put 27 on Home on 12 January. Dismissing hides it until another one falls due.

---

## 2. Decisions (all agreed)

| # | Question | Recommendation |
|---|---|---|
| 1 | **Should Admin send the emails?** | **No.** Keep sending from Gmail and log it in Admin. Replies already arrive there, and cold emails sent through the system behind booking confirmations could push those confirmations into spam. |
| 2 | **What about the 5 January send?** | **Leave it exactly as it is.** Move the sheet into Admin after it runs, so those 27 arrive as "Contacted, 5 Jan" with follow-ups due on 12 January. |
| 3 | **Do the 9 past clients come across?** | **Yes**, as outbound leads with the Past client badge. |
| 4 | **Do the 69 regulars come across?** | **No.** They're players we might ask for an introduction, not companies. If one introduces a company, add that as a lead with "Referral" and their name. |
| 5 | **Follow-up timing: 7, 3 and 5 days, closing after two follow-ups?** | **Yes** to start with. It's quick to change. |
| 6 | **Does a lead need an owner?** | **Not yet.** History already shows who did what. Worth adding if two or more people start working leads. |

---

## 3. Phases

**Phase 1: the tab and the leads.** Everything in section 1, plus the move from the sheet and Ask AI. Needs to be live by **12 January**, when the first follow-ups are due.

**Phase 2: less typing.**
- **Email templates** in Admin (the four we wrote for January, plus follow-ups). "Write email" opens Gmail with the company, the line to mention and the tracked link filled in. You read it and send.
- **From Booked:** create a payment link or a draft Showcase entry with the details filled in.
- **Results:** contacted → replied → proposal → booked, by inbound or outbound and by campaign. Phase 1 records what this needs.
- **Paste a list** of companies from a sheet.

**Phase 3, only if logging replies becomes a chore: Gmail.** Admin would notice replies in hello@ and move the lead by itself. The Google sign-in used for calendar invites could be extended to do it, but Admin would then be able to read that mailbox, so it needs its own decision.

**Left out:** automatic sending, open tracking, scoring, and reminders to individual admins.

---

## 4. Technical plan (Phase 1)

### Database: migration `055_corporate_leads.sql`

A new `corporate_leads` table rather than changing `corporate_enquiries`, so the live form keeps working between the migration and the Worker deploy.

- **`corporate_leads`**: `direction` (`inbound` / `outbound`), `channel`, `source`, company fields, contact fields (nullable), request fields (nullable, same checks as 043), `why_now`, `mention`, `research_url`, `status` (043's values plus `talking`), `closed_reason`, `quoted_amount_inr`, `event_date`, `next_follow_up_on`, `last_contacted_at`, `contact_count`, `email_domain`, `created_by`, timestamps.
  - Checks: `closed_reason` only with `lost`; a follow-up date only while the lead is open or "not now"; amounts can't be negative. What the form requires is checked by the Worker, not here, so an admin can still clear a wrong phone number.
- **`corporate_lead_history`**: `lead_id`, `kind`, `channel`, `body`, `details` JSONB (form answers, old and new stage), `happened_at`, `created_by`. Its id comes from the browser, so a double tap can't log twice.
- **RPCs**, each locking the lead: `corporate_lead_log` (history, stage and follow-up date together; takes several leads), `corporate_lead_undo` (the latest entry only), and `corporate_lead_from_form` (match or create).
- RLS on with no policies, `grant all` to `authenticated, service_role`, `revoke all` from `anon`.
- `analytics.corporate_leads` and `analytics.corporate_lead_history` with no names, emails, phones or free text.
- Copies existing enquiries across, keeping their ids so dismissals and old links still work. `corporate_enquiries` and its view are dropped in a later migration.

Not called `leads`: that table already exists and holds event drop-offs.

### Worker

- `corporate-enquiry.ts` keeps its validation and calls `corporate_lead_from_form`. `POST /api/corporate-enquiry` doesn't change for the site, and the reply never hints that a company was already on our list.
- `admin/corporate-leads.ts` replaces `admin/corporate-enquiries.ts`: list, create, edit, `log` (one or many), `undo`. Full admins only.
- `corporate-lead-options.ts`: stages, channels, reasons and follow-up days, copied in Admin and covered by the parity test.
- `needs-you.ts` / `summary.ts`: enquiries read from the new table under the same `enquiry:<id>` keys. New `corporate_followups` key, whose `seen_at` is the newest due date. Add it to `KEY_RE`, the counts and `unchecked`.
- Alert email: new link, and the "You wrote to them" line.
- Ask AI: context, routes, and a line separating `leads` (event drop-offs) from `corporate_leads`.

### Admin

- `Corporate.tsx` becomes the tab shell; the showcase moves to `CorporateShowcase.tsx` unchanged; new `CorporateLeads.tsx`, a lead sheet, and an add form.
- Redirects from `/events/corporate/enquiries` (keeping `?enquiry=`) and `/corporate`. Sidebar, Events page and Needs you links updated.

### Tests

- Form: new lead, joins by email, phone and domain, free email domains never match, a booked lead isn't touched, bot field still ignored.
- Log: each button's stage and date, several at once, double tap, undo.
- Needs you: follow-ups fold into one row; dismissing holds until a newer one is due.
- Parity of labels, the redirects, and the whole flow at phone width.

### Rollout

1. Apply 055 (check `supabase migration list --linked` first).
2. Deploy the Worker, then run the copy again for any enquiry that arrived in between.
3. Push Admin. The old enquiries page shows an error for the few minutes between steps 2 and 3.
4. Send a test enquiry, check both emails and the lead, mark it as junk.
5. After the 5 January send has run, move the 47 and 9 companies across: read both tabs with the Sheets connector into a JSON file outside the repo, run `worker/scripts/corporate-leads-from-sheet.ts`, look over the SQL, then run it. First check whether any of them already filled in the form, so they don't get a second lead. Check the counts match and that every company that was sent has a 12 January follow-up. Then delete the script. Then rename those sheet tabs "(moved to Admin)", not before, because the send task looks for the tab called "Outbound".
6. A week or so later, drop `corporate_enquiries` and `analytics.corporate_enquiries` in a new migration.
