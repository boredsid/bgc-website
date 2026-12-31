# Corporate leads: several contacts per company

**Date:** 2026-12-31
**Status:** Approved 2026-12-31 with all four recommendations in section 2, and live the same day: migration 056, then the Worker, then Admin. It went out before the 5 January send after all (see decision 4). Until that send has run, don't change the main contact on a lead that is still "Not contacted".
**Builds on:** `2026-12-31-corporate-leads.md` (migration 055)
**Note:** this repo is public. Keep company names, contacts and quotes out of this file.

## Goal

1. A lead can hold everyone we talk to at a company, each with their own name, role, phone and email.
2. Nobody's details are lost when someone else from the company gets in touch.
3. The history says who we wrote to and who replied.

## What we have today

Checked in the live database on 31 December 2026:

- A lead has room for one person. There are 30 leads: 27 outbound, not contacted yet, and 3 inbound (2 of them junk).
- **All 27 outbound leads have only a general inbox and a role to look for, with no name.** When a real person answers, they will be the second contact on that lead, so this will come up from the first reply.
- If someone else from the company fills in the website form, they replace the current contact. The old details stay in the history. This hasn't happened yet.
- The 5 January send reads each lead's email directly from the database and logs through `corporate_lead_log`. Both have to keep working exactly as they do now.

---

## 1. How it works

### On a lead

"Contact" becomes "Contacts". The main contact comes first.

```
Contacts                                [+ Add contact]

Priya Rao · People lead                 [Main]   Edit
98450 31207 · priya@acme.com
Replied 8 Jan
[WhatsApp] [Call] [Email]

hello@acme.com                                   Edit
Look for: Head of People
Wrote 5 Jan
[Email]
```

- A contact needs at least one of name, role, phone or email.
- Someone with no name is shown by their email or phone.
- Each person has their own WhatsApp, Call and Email buttons, and the message uses their name.
- Under each person: when we last wrote to them and when they last replied, taken from the history.
- **Edit** changes the details, makes them the main contact, or removes them. Removing asks first, and what was logged with them stays in the history.

### The main contact

Every lead with contacts has exactly one main contact. It's who the "Who?" question starts on, and who a message logged for several leads at once counts as sent to.

- The first contact added is the main one.
- When you add a named person and the main contact is only an inbox, "Main contact" is already ticked. You can untick it.
- If you remove the main contact, the one added earliest takes over.

### Logging

| Tap | What changes |
|---|---|
| **We wrote to them**, **Sent a proposal** | Asks "Who?" only when the lead has two or more contacts. The main contact is already picked. |
| **They replied** | Always shows "Who?", with **Someone new** as the last choice. That opens name, role, phone and email in the same box, and saves the person and the reply together. |
| Everything else | No change |

The history then reads "We wrote to hello@acme.com · Email" and "Priya Rao replied".

The stage, follow-up date and "written 3 times with no reply" stay with the company, not the person. Otherwise one company could be due three times.

### When someone fills in the website form

How the form finds the lead stays the same, except that it checks every contact's email and phone instead of only one. Then:

- **Someone we already have** (same email, or same phone and name): their details are updated.
- **Someone new:** they're added, and everyone else stays.
- Either way they become the main contact, because they're the one waiting for an answer.

The visitor sees the same page and gets the same email, so they still can't tell that their company was on our list.

### Adding and editing a lead

- **Add lead** keeps its name, phone, email and role boxes, which create the first contact. Add more people from the lead afterwards.
- **Edit details** no longer shows those boxes, because people are edited under Contacts.
- **Search** covers every contact's name, email and phone.

---

## 2. Decisions (all agreed)

| # | Question | Recommendation |
|---|---|---|
| 1 | **Does someone who fills in the form become the main contact?** | **Yes.** They asked, so they're the one to answer. You can change it back under Edit. |
| 2 | **Can you add a new person while logging a reply?** | **Yes.** With 27 general inboxes, most first replies will come from someone we don't have yet. |
| 3 | **Do follow-ups stay one per company?** | **Yes.** You still see when each person was last written to. |
| 4 | **When does it go live?** | **Changed on 31 December: now, before the 5 January send.** The recommendation was to wait. The send works either way, and its exact statements were tested on the live database after 056. The one thing to avoid until it has run is making someone else the main contact on a lead that is still "Not contacted", including by adding a named person there, because the send would then skip that company's draft. |

---

## 3. Technical plan

### Database: migration `056_corporate_lead_contacts.sql`

056 is free, both in the repo and in the live database.

**Table `corporate_lead_contacts`**

- `id` (made by the browser, so a double tap adds one), `lead_id` (cascades with the lead), `name`, `role`, `email`, `phone` (same length checks as 055), `is_main`, `created_by`, `created_at`, `updated_at`.
- Check: at least one of name, role, email or phone.
- Unique indexes: one main contact per lead (`lead_id` where `is_main`), and no repeated email within a lead. The same person may be on two leads, e.g. an agency.
- RLS on with no policies, `revoke all` from `anon`, `grant all` to `authenticated, service_role`.

**The lead's own contact columns stay, as a copy of the main contact.** A trigger on the contacts table keeps `contact_name`, `contact_role`, `email` and `phone` up to date and moves the lead's `updated_at`. `corporate_events.company_name` already works this way. It means the 5 January task, the list and the older Worker keep reading the same columns. Nothing should write to them directly any more.

**Functions**, each locking the lead first:

| Function | Change |
|---|---|
| `corporate_lead_contact_save` | New. Adds or edits one person, and makes them main if asked. |
| `corporate_lead_contact_remove` | New. Picks the next main contact when needed. |
| `corporate_lead_add` | Same inputs. Creates the first contact from them. |
| `corporate_lead_from_form` | Same inputs. Finds the lead through any contact, then updates or adds the person and makes them main. |
| `corporate_lead_log` | One new last input, `p_contact_id`, default null. Null means the main contact. Saves `{id, name}` in the entry's `details.contact`, so the history still reads properly after someone is renamed or removed. |
| `corporate_lead_undo` | No change. Undoing a reply doesn't remove a person added with it. |

- **`corporate_lead_log` has to be dropped and created again.** `create or replace` with an extra input would leave two versions side by side, and every existing call, including the 5 January one, would fail as ambiguous. Grants are given again after.
- **Which person a form belongs to**, in this order: same email; same phone, when the name matches or we have no name; same name, when we have no email or phone for them. Otherwise it's someone new. A role is kept only if the name is unchanged, as now. Details that get replaced still go into the entry's `previous_contact`.

**Existing data**

- Every lead with a contact gets one row, marked main. This runs before the trigger is created, so `updated_at` doesn't move on every lead.
- "Wrote", "replied", "proposal" and website form entries already logged get that contact, so the 5 January emails show under the right person. Leads whose contact was replaced by a form are skipped.
- Safe to run twice.

**Ask AI:** no view for the new table. It holds only personal details.

### Worker

- `admin/corporate-leads.ts`
  - Every lead comes back with `contacts`, main first, fetched in the same query.
  - `POST /:id/contacts`, `PATCH /:id/contacts/:contactId` and `DELETE /:id/contacts/:contactId`. Each returns the whole lead. The router currently treats everything after the root as a lead id, so it needs to read the extra parts.
  - `POST /log` takes `contact_id`, for one lead only and only for wrote, replied and proposal.
  - `PATCH /:id` refuses contact fields with "Refresh the page to edit contacts", so an Admin tab left open can't lose an edit silently.
  - Plain messages for an email already on that lead, and for a person someone else just removed.
- **Domains.** `domains` is worked out from the website and every contact's email, by one helper that runs after either changes. This replaces the current code that works out which domain an edit replaced.
- `corporate-enquiry.ts`, both emails, Home and the public endpoint don't change.
- `instagram/test-db.ts`, the test stand-in for Supabase, needs to understand a nested select.

### Admin

- `lib/corporateLead.ts`: a `LeadContact` type, `contacts` on `CorporateLead`, `contactLabel`, search over all contacts, history titles with names, and the "Wrote 5 Jan · Replied 8 Jan" line. The WhatsApp and email helpers take a contact.
- New `components/corporate/LeadContacts.tsx` (the block on the lead), `ContactFields.tsx` (the inputs, shared) and `ContactFormDrawer.tsx` (add, edit, remove).
- `LeadSheet.tsx`: uses the new block. The website moves to "About this lead". Older "The contact before was…" entries still show.
- `LogLeadDialog.tsx`: "Who?" and "Someone new". A new person is saved first and the log second. Both ids are made when the box opens, so trying again after a failure can't add the person or the reply twice.
- `LeadFormDrawer.tsx`: contact boxes only when adding.

### Docs

`AGENTS.md`: the migration list, the table list, and the Corporate leads notes (contacts are the source, the lead's own columns are a copy, and why `corporate_lead_log` must never have two versions).

### Tests

The Worker tests run the real migrations in an in-memory Postgres.

- **The 5 January task:** its exact lead query and exact log statement, copied from the task, still work.
- **Migration:** one main contact per existing lead, `updated_at` unchanged, earlier entries get their contact, running it twice changes nothing, `anon` can't read the table.
- **Contacts:** add, edit, remove, first is main, switching main, removing the main one, removing the last one, double tap, repeated email, editing someone who was just removed. The lead's own columns match the main contact after each.
- **Form:** someone new is added and nobody is lost; a match through a second contact's email or phone; an inbox with no name; same phone with a different name; the reply to the visitor is the same in every case.
- **Logging:** named contact, main by default, several leads at once, a contact from another lead is refused, undo.
- **Admin:** "Who?" appears only when it should, "Someone new" saves both and survives a failed save, search finds a second contact, removing asks first.
- By hand: the whole flow at phone width.

### Rollout

1. Not during a quiz: check the live migrations and apply 056. The current Worker keeps working with it, but contacts shouldn't be edited in Admin until step 3 is done.
2. Deploy the Worker.
3. Push Admin. For the few minutes between steps 2 and 3, saving "Edit details" asks people to refresh.
4. Nobody to add back: no form had replaced anyone's details when 056 was applied.
5. Check with a test company: add two people, log a reply from someone new, send the website form as a third person, then mark it as junk.

**Going back:** the previous Worker and Admin work with 056 in place, because the lead's own columns are still filled in. The database doesn't need undoing. The previous Worker's own tests were run against 056: the only differences were the intended ones in what the form does.

---

## 4. Left out

- **Follow-up dates per person.** See decision 3.
- **A shared address book** across leads. Someone at two companies is two contacts.
- **Adding several people while adding a lead.** They can be added straight after.
- **Moving people between leads**, and merging two leads for the same company.
- **Naming the new person in the alert email.** It already shows who filled in the form.
