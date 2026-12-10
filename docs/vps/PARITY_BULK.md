# Bulk messaging parity (SMS, email, WhatsApp) — VPS vs GoHighLevel

Branch `bulk-messaging`. Every item of the GoHighLevel bulk messaging flow, our equivalent on the VPS, its status
before this branch and now, and the evidence. "Works" means a test on a real PostgreSQL goes through the real path with
fake providers (`server/test/bulk-messaging.test.js`, below "BM") or a page test mounts the real dialog
(`tests/integration/*`).

The path: Contacts page (`src/pages/account/AccountContacts.jsx`) → dialog (`BulkSmsModal.jsx`, `BulkEmailModal.jsx`,
`BulkWhatsAppModal.jsx`) → API (`server/src/conversations/bulk.js`, `server/src/email/routes.js`) → recipients worked
out in SQL (`server/src/conversations/bulkAudience.js`) → job rows (`jobs`, `job_items`, `campaign_recipients`,
`bulk_action_batches`) → worker (`server/src/jobs/runner.js` + `bulkJobHandlers`; email: `server/src/email/dispatcher.js`)
→ `deliverSms` (`server/src/conversations/send.js`) / the email service → status callbacks (`/webhooks/sms-status`,
`/hooks/whatsapp`, `/hooks/ses-events`, `/t/o`, `/t/c`, `/unsubscribe`) → `bulkStats.js` / `email/events.js` →
recipient status and job stats → Bulk Actions tab (`src/components/contacts/tabs/BulkActionsView.jsx`).

## Counts

|          | works | partial | missing | broken | total |
|----------|------:|--------:|--------:|-------:|------:|
| before   | 20    | 10      | 3       | 1      | 34    |
| after    | 32    | 2       | 0       | 0      | 34    |

## Checklist

### Contacts → select rows → bulk actions

| # | GoHighLevel | Ours | Before | Now | Evidence |
|---|---|---|---|---|---|
| 1 | Send SMS | selection bar / More ▾ → `BulkSmsModal` → `POST /v1/accounts/:a/messaging/bulk` | works | works | BM "start with filters …"; page test `bulk-sms-dialog` |
| 2 | Send email | `BulkEmailModal` → `POST /v1/accounts/:a/email/bulk` | works | works | BM "select all (tag news) …"; `bulk-email-dialog` |
| 3 | Send WhatsApp (More ▾) | `BulkWhatsAppModal` → `POST …/messaging/bulk` channel whatsapp | works | works | BM "bulk WhatsApp" |
| 4 | "Select all: N" of the filtered list | `pgSelectAll` (`src/lib/contactsApi.js`) → `GET /v1/accounts/:a/contacts/ids` (same filter as the list, keyset pages of 5,000, max 250,000); bulk SMS / email / WhatsApp send the list's **filter** (`filters`, the query `specToQuery` builds for the list) and the server works out the recipients in SQL | **broken**: on a VPS sub-account "Select All" called the Firebase `contactsQuery` callable, and the dialogs fetched every selected contact through Firebase and refused more than 5,000 | works | BM "preview: the filtered list (tag vip) …" (count = the list's own `/contacts/count`), "start with filters: rows for all 8 …" |

### Bulk SMS dialog

| # | GoHighLevel | Ours | Before | Now | Evidence |
|---|---|---|---|---|---|
| 5 | From number (or the default) | "From phone number": numbers assigned to the sub-account (`getTwilioNumbers`); server refuses others; empty = default / conversation number | works | works | BM sends `From: SECOND`; new sub-account sends from the agency default number |
| 6 | Message with merge fields / custom values | `renderMessage` (contact, user, location, custom values, custom fields, trigger links) per recipient | works | works | BM body "Hi Asha, code SAVE20" |
| 7 | Snippets / templates | "Pick an SMS template" (Snippet + SmsTemplate via `scopedList`) | works | works | `bulk-sms-dialog` |
| 8 | Media attachment (MMS) | upload or Media Storage; ≤ 5 files, 5 MB | partial: a file picked from Media Storage (`{ media_id }`) was refused by the server ("not in this sub-account's conversation files") | works: `withMediaPaths` fills in path + this server's link | BM asserts `MediaUrl` and "MMS Sent to …" |
| 9 | Character and segment counter | `smsSegments` (GSM-7 160/153, Unicode 70/67) + total segments | works | works | `tests/bulk-messaging.test.js` (root), `bulk-sms-dialog` |
| 10 | Test send | "Send a test SMS" → `POST …/messaging/bulk/test` (merge fields for the first contact, nothing recorded) | **missing** | works (VPS sub-accounts) | BM "test SMS: one text …" |
| 11 | Send now or schedule | Mode: all at once / scheduled | works | works | BM "scheduled: … Asia/Kolkata" |
| 12 | Drip: batch quantity, every X min/h/days, chosen days, between hours, account time zone | `bulkSchedule.cjs` (`normalizeSchedule`, `planBatches`, `isAllowed`) + `bulk_action_batches` | works | works | BM "drip: batches of 2 every hour, only on chosen days and between chosen hours" (first slot inside the IST window, handler waits outside it, run next batch now) |

### Bulk email dialog

| # | GoHighLevel | Ours | Before | Now | Evidence |
|---|---|---|---|---|---|
| 13 | From name and address | From name in the dialog; the address is the sub-account's verified sender (Settings → Email Services, `email/identities.js`), else the platform sender with Reply-To | partial | partial: the address cannot be picked per send (one verified identity per sub-account) | `email.test.js` identities |
| 14 | Subject | required, merge fields | works | works | BM subject "Hi Ana" |
| 15 | Template or the builder | email templates (`pgListEmailTemplates`), HTML / plain editor with images, merge fields | partial | partial: no drag-and-drop builder in the bulk dialog (templates made in the builder can be picked) | `bulk-email-dialog` |
| 16 | Attachments | Media Storage files, ≤ 5, 5 MB each | works | works | `email.test.js` "attachments from Media Storage" |
| 17 | Test e-mail | "Send test" → `POST …/email/bulk/test` to the caller | works | works | BM test e-mail to the caller |
| 18 | Send now / schedule / drip | same schedule model as SMS | works | works | BM "retry failed email; drip in the account time zone …" (10:00 IST) |
| 19 | Tracking: opens, clicks, bounces, unsubscribes | open pixel `/t/o`, click redirect `/t/c`, `List-Unsubscribe` + `/unsubscribe`, SES events (SNS) → `campaign_recipients` + `jobs.stats` | works | works | BM: opened / clicked / unsubscribed / bounced / hard_bounced = 1 each, recipient flags |

### Contacts → Bulk Actions tab

| # | GoHighLevel | Ours | Before | Now | Evidence |
|---|---|---|---|---|---|
| 20 | List: name, type, user, created, status, progress | `BulkActionsView` over `GET /v1/accounts/:a/jobs` | works | works | `bulk-actions` page test; BM lists the job |
| 21 | Status queued / running / paused / completed / failed / cancelled | `jobs.status` (+ completed_with_errors, scheduled) | works | works | BM |
| 22 | success / failed / skipped counts | `jobs.stats` recounted from recipient rows at the end | works | works | BM `[sent, skipped, failed, processed]` |
| 23 | Per-job details: recipients with status and reason, stats | drawer "Recipients" → `GET …/bulk/:id/recipients?status&after` | partial: first 500 rows only, filters applied in the browser to those 500, raw reason codes | works: server-side status filter (sent / failed / skipped / pending / delivered / replied …), counts per status, 500 a page with "Show more", readable reasons | BM "status callbacks …", "recipients page 500 at a time" |
| 24 | Pause / resume / cancel | `POST …/bulk/:id/control` | partial: cancelling a drip waiting for its next batch left it "Stopping…" until that slot (hours) | works: a job no worker is holding is cancelled at once | BM drip test (cancel → cancelled) |
| 25 | Retry failed | op `retry_failed` (SMS / WhatsApp / email), drawer "Retry Failed" | **missing** | works: failed rows go back in line; sends that were cut off (may have arrived) and skips are never repeated | BM "retry failed: …", "retry failed email …" |

### Skips and rules

| # | GoHighLevel | Ours | Before | Now | Evidence |
|---|---|---|---|---|---|
| 26 | DND per channel skips, with reason | `dnd_sms` / `dnd_whatsapp` / `unsubscribed_or_dnd_email` at start (SQL) and again at send time | partial: SMS ignored a bare `dnd: true` (older contacts: all channels) | works | BM `dndAll` contact skipped |
| 27 | SMS opt-out (STOP) skipped, with reason | `messaging_opt_events` checked at start (`opted_out_sms`) and by `deliverSms`; Twilio 21610 records the opt-out | partial: only found at send time | works | BM "Stop" skipped up front; 21610 → skipped, next preview skips it |
| 28 | Invalid / missing phone or e-mail skipped | `no_phone`, `invalid_phone`, `no_valid_email`, `duplicate_address`, `suppressed`, `contact_not_found` | works | works | BM skippedBy |

### Throughput and errors

| # | GoHighLevel | Ours | Before | Now | Evidence |
|---|---|---|---|---|---|
| 29 | Rate limit per number (Twilio) | 60/min per sending number (`bulk_sms_number`, shared by every sub-account using that number) + 45/min per sub-account | partial: per sub-account only | works | BM "throughput: a number at its per-minute limit …" |
| 30 | Retries on transient errors | 429 / 5xx / Twilio 20429, 20500, 20503 / MSG91 unavailable → back in line with backoff (30 s, 60 s, …), at most 3 attempts | **missing**: any error failed the recipient | works | BM "transient errors go back in line …" (429 then sent; 503 ×3 then failed) |
| 31 | No retry on permanent errors (21610 …) | 21610 → skipped `opted_out_sms`; 21211 / 21614 / 21408 … → failed with the code; timeouts failed and never repeated (may have been sent) | works | works | BM (21211 sent once; timeout `interrupted`) |

### Scale and setup

| # | GoHighLevel | Ours | Before | Now | Evidence |
|---|---|---|---|---|---|
| 32 | Server jobs, in chunks, resumable, never everything in memory (170k contacts) | recipients + job items written by one `INSERT … SELECT` per job (`bulkAudience.js`), worker sends 10 a chunk with a lease, at-most-once claim | partial: the start request loaded every contact into Node and refused > 5,000 | works (≤ 250,000 per action) | BM filter start; "recipients page 500 at a time" (620 ids) |
| 33 | Brand-new sub-account can send, or is told what is missing | agency default Twilio number used with no setup; else "No SMS number assigned to this sub-account — add one in Settings → Phone System." / Twilio not connected / no WhatsApp sender; the dialogs show the server's message (`preview.problem`) before sending | partial: "Twilio is not configured. Add your Account SID…" / "Settings → Phone Numbers" | works | BM "a brand-new sub-account" (3 tests) |
| 34 | Bulk WhatsApp (template messages when required) | Twilio: text; Meta Cloud: an approved template is required, variables (merge fields) filled per contact, delivery from the Meta webhook | works | works | BM "Meta WhatsApp Cloud: …" |

## Only a real provider can verify

- Twilio: real carrier delivery / `undelivered` codes (30003–30008), MMS fetching our signed media links from
  `/v1/files/…`, the real 1 msg/s long-code throughput (and 10DLC / toll-free / short-code limits), Advanced Opt-Out
  behaviour on a Messaging Service.
- Meta WhatsApp: template approval / category pricing, the 24-hour window on real conversations, delivery / read
  statuses order.
- Amazon SES: sending out of the sandbox, real bounces / complaints through SNS, open tracking with image proxies
  (Gmail / Apple Mail Privacy Protection inflate opens), click scanners.
- MSG91 / India DLT: template matching on real DLT registrations and the promotional 10:00–21:00 window.

## Not done here (other areas)

- Smart-list *conditions* are not yet applied by the VPS Contacts list (`specToQuery` lists them as unsupported); the
  bulk selection sends exactly what the list applies — the filter builder work will extend both together.
- The agency-level Contacts page (`ContactsTab.jsx`) still opens the dialogs with the rows it holds (no "Select all"
  by filter).

## VPS only (Firebase = sign-in only)

Every sub-account is treated as a VPS sub-account in this area. Removed from the bulk path:

- `src/lib/bulkMessagingApi.js`: the `startBulkMessage`, `controlBulkAction` and `sendBulkTestEmail` callables and the
  Firebase Storage upload of MMS files (now `POST /v1/accounts/:a/uploads`, area `conversations/bulk`).
- `src/lib/bulkActions.js`: the `bulkJobs` callable (contacts / tag / pipeline / deals / conversation-delete jobs now
  start through `/v1/accounts/:a/jobs/*`), every Firestore `BulkAction` / `BulkActionBatch` read and write
  (`onSnapshot`, `addDoc`, `updateDoc`); browser-run records are VPS account records; the running list is
  `GET /v1/me/running-bulk-actions`.
- `src/pages/account/AccountContacts.jsx`: "Select All" no longer calls `contactsQuery`; the bulk dialogs no longer
  fetch the selection through `contactsQuery` (`fetchCompactContacts`).
- `BulkSmsModal` / `BulkEmailModal` / `BulkWhatsAppModal` / `MergeFieldPicker`: numbers, snippets, templates, custom
  values / fields and the email sender status from the VPS API; no Firestore reads.
- `BulkActionsView`: recipients only from the VPS; Firestore `CampaignRecipient` reads and `BulkAction` deletes gone.
- Pause / resume / cancel / run now / retry failed / **Edit Schedule** (`update_schedule`, new on the VPS:
  `rescheduleJob` re-plans the waiting recipients in the account time zone) all go to the VPS control routes.

Still using Firebase outside Auth (not in this area; left for their owners):

- `src/pages/account/AccountContacts.jsx` (Contacts page): smart lists, workflows, custom fields and the CSV import
  still go through `firestoreCrud` / `onSnapshot` / the `contactsServer` callable for export and facets (the filter
  builder / contacts work).
- `src/lib/smsProviderApi.js` (`smsSettings`, used by the SMS dialog for MSG91 / DLT): a callable name, but the callable
  router already sends it to the VPS (`/v1/callables/smsSettings`).
- `src/components/contacts/ContactsTab.jsx` (agency-level Contacts page) opens the same dialogs with the rows it holds.

## The Bulk Actions page itself, side by side with GoHighLevel (2026-12-10)

Added: Operation, Created, Completed and Statistics columns; a filter for one action and for queued / scheduled /
paused; the Statistics popup (messages: pending / sent / delivered / error / skipped, imports: every row with what it
became, 20 a page, CSV); import rows kept in `job_row_results`; **Show Imported** (the contact filter "Imported File")
and **Revert** (the contacts an import created go to the Recycle Bin; updated ones keep their new values).
