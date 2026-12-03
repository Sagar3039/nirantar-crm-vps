# Contacts parity with HighLevel (VPS)

Checklist of the Contacts list and the contact page as seen live in the owner's HighLevel account, against the VPS
version (Node API in `server/`, PostgreSQL, React app in `src/`). A feature counts as **works** only when a test shows
it end to end: saved, read back, and the side effect happened. A button that only exists does not count.

Branch `contacts-parity` (2026-12-03). Other agents own the filter builder / smart-list conditions / custom field types
(`filters-custom-fields`), the conversation panel and header name block (`conversations-ux`), bulk SMS / email /
WhatsApp sending (`bulk-messaging`) and the companies redesign; those rows say so and are not counted.

## Where the proof is

| Short name | File | What it runs |
| --- | --- | --- |
| **S-parity** | `server/test/contacts-parity.test.js` | the real API on a real PostgreSQL (15 tests) |
| **S-conv** | `server/test/conversations.test.js` | sends, DND, voice webhooks (incl. the new calls DND test) |
| **S-*name*** | `server/test/<name>.test.js` | other existing server suites |
| **P-parity** | `tests/integration/contacts-parity.integration.mjs` | the real pages in jsdom **against the real API + PostgreSQL** (44 checks, every one reads the database back, and no Firestore read / callable is allowed); part of `npm run test:pages` |
| **P-large** | `tests/integration/contacts-large.integration.mjs` | (from main, filters agent) the Contacts list of an 8,000-contact sub-account against the real API + PostgreSQL |
| **P-*name*** | `tests/integration/<name>.integration.mjs` | other page tests (mocked backends) |
| **U-parity** | `tests/contacts-parity-model.test.js` | pure helpers (columns, "Unsaved changes", export filters); part of `npm test` |

`npm run test:e2e` drives the Firebase emulators, not the VPS API, so it cannot prove VPS behaviour; P-parity is the
end-to-end proof instead (real API + real database behind the real pages).

## Summary

| | works | partial | missing | broken | not ours |
| --- | --- | --- | --- | --- | --- |
| Before | 40 | 6 | 9 | 1 | 7 |
| After | 52 | 1 | 3 | 0 | 7 |

(56 counted rows; "not ours" rows are listed but not counted; More ▸ Trigger automation / Export repeat #15 / #14.)

Still not done: **AI campaign / Start AI campaign** (missing: there is no AI-campaign product module to start),
**Client portal from the contact page** (missing: membership invites live in Memberships; no per-contact portal action
yet), **DND "inbound"** (partial: saved and shown, not enforced; HighLevel's meaning of inbound DND for calls vs. texts
needs a product decision before inbound messages are dropped or muted).

## Contacts list

| # | HighLevel | Ours (file) | Before | After | Evidence |
| --- | --- | --- | --- | --- | --- |
| 1 | Tabs: Smart Lists, Bulk Actions, Custom Fields, Tasks, Companies | `src/pages/account/AccountContacts.jsx` tabs (+ Duplicates, Recycle Bin) | works | works | P-parity (list, Tasks tab), P-bulk-actions, P-custom-fields |
| 2 | Smart list tabs, "+ Add" | `src/components/contacts/tabs/SmartListsView.jsx`, `AddSmartListPanel.jsx`; SmartList records `server/src/records/routes.js` | works | works | P-agency-mixed-backends (VPS smart lists), P-parity (saved list tab) |
| 3 | AI campaign | none | missing | missing | no AI-campaign module (see above) |
| 4 | Import | `ImportWizard.jsx`, `src/lib/serverImport.js`, `POST /jobs/imports` | works | works | P-contacts-import, S-intake / server import tests, U contact-import-* |
| 5 | ⋮ page menu | `AccountContacts.jsx` "More contact actions" (Export all, Import, Custom fields, Refresh) | works | works | P-parity (Export All from the ⋮ menu) |
| 6 | Filters | filter builder | — | — | not ours (`filters-custom-fields`) |
| 7 | Sort | `AccountContacts.jsx` SORT_OPTIONS, `server/src/repo/contacts.js` SORTS | works | works | P-contacts-large, P-parity (sort change on a smart list) |
| 8 | Count pill | `AccountContacts.jsx` (`listTotal`, server `?total=1`) | works | works | P-contacts-large |
| 9 | "Unsaved changes" (Save / Save as new) | `AccountContacts.jsx` pill, `src/lib/contactListModel.js` smartListChanges / smartListUpdate | missing | works | U-parity (what differs, what Save writes); P-parity (pill appears, Save writes the SmartList record, pill goes away) |
| 10 | Columns chooser (7/36), remembered | `AccountContacts.jsx` column picker + localStorage per person and sub-account (`columnsStorageKey`) | partial (only inside a saved smart list) | works | U-parity (restoreColumns); P-parity (saved, restored on the next visit) |
| 11 | Search | `AccountContacts.jsx` search, `GET /contacts?q=` (pg_trgm) | works | works | P-contacts-large, S-records / S-api |
| 12 | Paging: Page 1 of N, page size, Prev / Next | `AccountContacts.jsx`, `useLargeContacts.js` (keyset cursors) | works | works | P-contacts-large, P-large-account |
| 13 | Row checkbox → "Selected: 1 / Select all: N" | `AccountContacts.jsx` selection bar ("Select All N" across pages) | works | works | P-contacts-large |
| 14 | Export | `POST /jobs/contacts {op:"export"}` → `server/src/jobs/contactParityHandlers.js` (CSV with every contact custom field) → `GET /jobs/:id/export.csv`; page: `exportOnServer` | partial (built in the browser, pulling every row of a 170k list) | works | S-parity (filtered set, custom field column, formula-safe CSV, tenant check, expiry); P-parity (server job, CSV downloaded with the custom field) |
| 15 | Trigger automation | `POST /jobs/contacts {op:"add_to_workflow"}` → `contacts_add_to_workflow` (workflows/enroll.js manualEnroll) | broken (VPS answered "Workflows run on the old server … not available yet") | works | S-parity (each contact enrolled once, already-in skipped, unpublished refused, viewer 403); P-parity (selected rows → Enroll Contacts → runs exist); U contacts-write (routed to the server) |
| 16 | Send email (bulk) | `BulkEmailModal.jsx` | — | — | not ours (`bulk-messaging`) |
| 17 | Add tags (bulk, server job) | `BulkTagModal.jsx`, `POST /jobs/contacts {op:add_tags}` | works | works | P-tag-jobs, S-records |
| 18 | Delete (with Recycle Bin) | `BulkDeleteModal.jsx`, soft delete + `RecycleBinView.jsx`, `POST /jobs/recycle-bin` | works | works | P-recycle-bin, S-records / S-writes |
| 19 | Start AI campaign | none | missing | missing | see #3 |
| 20 | More ▸ Send SMS / Send email / Send WhatsApp | bulk dialogs | — | — | not ours (`bulk-messaging`) |
| 21 | More ▸ Request reviews | `AccountContacts.jsx` → `sendReviewRequest` (`server/src/reputation`) | works | works | S-reputation |
| 22 | More ▸ Manage companies | "Set Company" → job `set_field company` | works | works | S-records (set_field jobs) |
| 23 | More ▸ Manage opportunities | "Create Opportunities" → `POST /jobs/opportunities create_opportunities` | works | works | P-opportunity-server-jobs, S-opportunities |
| 24 | More ▸ Trigger automation | same as #15 | broken | works | see #15 |
| 25 | More ▸ Add tags / Remove tags | `BulkTagModal`, Remove Tags → jobs `add_tags` / `remove_tags` | works | works | P-tag-jobs |
| 26 | More ▸ Export | same as #14 | partial | works | see #14 |
| 27 | More ▸ Merge | `MergeContactsDialog.jsx` → `POST /contacts/merge` (`server/src/repo/merge.js`) | partial (moved only notes / activities) | works (conversations, notes, tasks, opportunities, deal contacts, appointments, files, contracts, invoices, payments, form entries, scheduled messages and tags move) | S-parity (merge test reads each table back) |
| 28 | More ▸ Verify email addresses | More ▸ "Verify Email Addresses" → job `contacts_verify_email` | missing | works | S-parity (bulk job: valid / invalid / skipped counts, excluded skipped); P-parity (bulk: both contacts verified) |
| 29 | More ▸ Delete | Delete button on the selection bar | works | works | P-recycle-bin |
| 30 | Tasks tab (every contact's tasks, filters) | `src/components/contacts/tasks/GHLTasksView.jsx` (VPS activities) | works (untested on a real backend) | works | P-parity (tasks of every contact, search filter, completing is saved), P-agency-mixed-backends |
| 31 | Companies tab | `CompaniesView.jsx` | — | — | not ours (companies redesign) |
| 32 | Custom Fields tab | `CustomFieldsTab.jsx` | — | — | not ours (`filters-custom-fields`) |

## Contact detail (`/account/:a/contacts/:id`)

| # | HighLevel | Ours (file) | Before | After | Evidence |
| --- | --- | --- | --- | --- | --- |
| 33 | "← Contact Details 1/4475 ‹ ›" through the current list | `ContactDetail.jsx` + `GET /contacts/:id/neighbours` (`server/src/records/contactParity.js`, keyset, list filters + sort travel in `location.state.listSpec`) | partial (only the 20 rows on screen; no position; nothing from a direct link on the VPS) | works | S-parity (position / total / prev / next, newest-first, tag filter, A–Z sort, contact outside the filter, tenant); P-parity ("2 / 3", Next, "3 / 3", Previous ×2) |
| 34 | Name with delete icon | "Delete contact" → soft delete (Recycle Bin) | works | works | S-records / S-writes (delete → bin → restore) |
| 35 | Owner dropdown | `ContactDetailsPanel.jsx` Owner (uid) | works | works | S-workflows (assignment notifies the owner) |
| 36 | Followers (multi-user) | `ContactDetailsPanel.jsx` Followers menu → `followers` (uids); notified by `server/src/workflows/staffNotify.js` | works (untested) | works | S-parity (saved / read back); P-parity (ticking a member saves the uid) |
| 37 | Tags (+) | `ContactDetailsPanel.jsx` tags → `POST /contacts/:id/tags` | works | works | P-tag-suggestions, S-records |
| 38 | Tabs All fields / DND / Actions | one panel with Contact / folders / DND sections + the right rail for actions | works (different layout) | works (different layout) | — |
| 39 | Search fields and folders | `ContactDetailsPanel.jsx` "Search fields…" | works | works | (pure UI filter) |
| 40 | First / last name | panel fields → `PATCH /contacts/:id` | works | works | S-records |
| 41 | Email + "+" extra emails | `additional_emails` column, default swap | works | works | S-parity (saved / read back), merge folds duplicates' emails in |
| 42 | Verify-email status | `ContactDetailsPanel.jsx` status chip + "Verify email" → `POST /contacts/:id/verify-email` (syntax, MX / A lookup, role / throw-away mailboxes) kept as `email_verification` | missing | works | S-parity (rules, one contact, kept on the contact); P-parity (button → "Invalid email" shown, saved) |
| 43 | "Exclude from email verification" | checkbox → `email_verification_excluded`; the route refuses and the bulk job skips | missing | works | S-parity; P-parity (saved, Verify button hidden) |
| 44 | Phone with flag, "+" extra phones | `PhoneInput`, `additional_phones` | works | works | S-parity |
| 45 | Phone type select | per-number type select → `phone_labels` | missing | works | S-parity; P-parity (Work saved for the number) |
| 46 | Date of birth / contact source / contact type (Lead/Customer) | `date_of_birth`, `source`, `status` | works | works | S-parity (saved / read back) |
| 47 | General Info + folders of custom fields | `ContactDetailsPanel.jsx` folders | — | — | not ours (`filters-custom-fields`) |
| 48 | DND per channel: all, SMS, calls & voicemail, email, WhatsApp, FB / Instagram (GMB n/a), inbound | DND section → `dnd_settings.<channel>` (one key per write) | works (saved) | works (saved) | S-parity (one channel at a time, others kept); P-parity (SMS box → only `sms` set) |
| 49 | DND enforced on sending: SMS / WhatsApp / email / FB / IG | `server/src/conversations/send.js`, `routes.js`, `records/conversationEmail.js`, `email/dispatcher.js`, `meta/index.js` | works | works | S-conv (STOP → DND, refused sends), S-email (DND skipped in bulk), S-meta |
| 50 | DND enforced: calls & voicemail | `server/src/conversations/webhooks.js` voice-outbound: a DND contact is not dialled | missing | works | S-conv "voice-outbound: a contact with Do Not Disturb for calls (or all channels) is not called" |
| 51 | DND: inbound | saved and shown only | partial | partial | needs a product decision (see Summary) |
| 52 | Actions ▸ Opportunities (+ Add) | Associations panel / `ContactOpportunities.jsx` | works | works | P-parity (the contact's deal listed), S-opportunities |
| 53 | Actions ▸ Workflows (add to / remove from) | Workflows panel → `/workflows/:id/enroll`, `/workflow-runs/:id/stop` | works (untested on a real backend) | works | P-parity (enrolled, then stopped, read back) |
| 54 | Actions ▸ Client portal | none on the contact page | missing | missing | see Summary |
| 55 | Footer: Created by, Created on, Audit logs | `ContactDetailsPanel.jsx` footer; `ContactAuditLogDialog.jsx` → `GET /contacts/:id/audit-logs` | partial ("Created on" missing; the link opened the activity panel) | works | S-parity (entries of that contact only, admins only); P-parity (dialog lists the entries) |
| 56 | Centre: Conversations + "Customize" | `ConversationPanel.jsx` | — | — | not ours (`conversations-ux`) |
| 57 | Right rail ▸ Activity timeline | `ContactDetail.jsx` Activity | works | works | S-records-contacts (timeline limit), P-large-account |
| 58 | Right rail ▸ Workflows | see #53 | works | works | P-parity |
| 59 | Right rail ▸ Opportunities | see #52 | works | works | P-parity |
| 60 | Right rail ▸ Tasks (create / complete / delete) | Tasks panel → `/activities` | works (untested on a real backend) | works | P-parity (create, complete, delete read back) |
| 61 | Right rail ▸ Notes (create / edit / delete) | Notes panel → `/activities`, `/contacts/:id/notes/:noteId` | works (untested on a real backend) | works | P-parity (create, edit, delete read back) |
| 62 | Right rail ▸ Appointments | Appointments panel → `appointmentsStore` (VPS calendars) | works (untested from this page) | works | P-parity (booked, saved for the contact, listed), S-calendars |
| 63 | Right rail ▸ Documents / contracts | Documents panel (ContactFile records) + `ContactContracts.jsx` | works (untested on a real backend) | works | P-parity (link saved, deleted), S-documents (contracts) |
| 64 | Right rail ▸ Payments | Payments panel → `GET /contacts/:id/payments` | works | works | S-records-contacts, P-parity (invoice listed) |
| 65 | Right rail ▸ AI | `AiInsightCard.jsx` | works | works | S-aiAssist, P-ai-assist-* |

Counting: rows marked "not ours" (6, 16, 20, 31, 32, 47, 56) are left out of the totals; #3/#19 (AI campaign), #54
(client portal) and #51 (inbound DND) are what is left. Rows 24 and 26 repeat 15 and 14 (the More menu) and are
counted once each with them.

## What changed (by file)

Server
- `server/migrations/999t_contacts_parity.sql`: `job_export_parts` (the CSV parts of an export job).
- `server/src/jobs/contactParityHandlers.js` (new): jobs `contacts_export`, `contacts_add_to_workflow`,
  `contacts_remove_from_workflow`, `contacts_verify_email`; email verification rules; export pruning (7 days).
- `server/src/jobs/handlers.js`, `server/src/worker.js`: registered; housekeeping prunes old exports.
- `server/src/app.js`: `POST /jobs/contacts` takes `export`, `add_to_workflow`, `remove_from_workflow`,
  `verify_email` (export permission, workflow checked up front, CSV header written with the job).
- `server/src/records/contactParity.js` (new): `GET /contacts/:id/neighbours`, `POST /contacts/:id/verify-email`,
  `GET /contacts/:id/audit-logs`, `GET /jobs/:id/export.csv` (streamed).
- `server/src/repo/merge.js`: merge also moves deals, deal contacts, appointments, tasks, contact files, contracts,
  scheduled messages, invoices, payments, form entries; drops the duplicates' read state.
- `server/src/conversations/webhooks.js`: outbound calls to a contact with DND calls / all are not placed.

App
- `src/pages/account/AccountContacts.jsx`: export as a server job (VPS), "Unsaved changes" Save / Save as new,
  remembered columns, More ▸ Verify Email Addresses, list spec passed to the contact page.
- `src/pages/account/ContactDetail.jsx`: server prev / next with "n / total", email verification, audit log dialog;
  documents form file / link inputs keyed (React warning fixed).
- `src/components/contacts/ContactDetailsPanel.jsx`: verification status + Verify + Exclude, phone type selects,
  Created on, "Audit logs" link.
- `src/components/contacts/ContactAuditLogDialog.jsx` (new).
- `src/lib/contactsApi.js`, `src/lib/contactsApiModel.js` (`jobFilters`), `src/lib/contactsWriteModel.js` (workflow
  jobs no longer refused on the VPS), `src/lib/contactListModel.js` (columns, smart-list changes),
  `src/utils/csvHelper.js` (`saveBlob`).

## Firebase for sign-in only (owner's rule, 2026-12-03)

Every account is treated as a VPS account. The pages and files of this area now read and write only the VPS API; the
Firestore / Firebase Storage / callable fallbacks were removed from:

- `src/pages/account/AccountContacts.jsx`: list always paged from the API (no Firestore list, no `contactsQuery`
  callable), smart lists (`smartListsApi`, merged from main) / workflows / pipelines / custom fields / sub-account via the VPS with the page's
  sub-account, Select All via `POST /contacts/query` action ids (the filter engine), team via `GET /assignees` (main's `server/src/records/assignees.js`), tags via `GET /tags`, export always the
  server job (filters incl. smart-list conditions go to the server filter engine; a hand-picked list by its ids),
  create-opportunities via `/jobs/opportunities`, review requests via `/v1/callables/sendReviewRequest`
  on the VPS, duplicate check via `/contacts/by-keys`.
- `src/pages/account/ContactDetail.jsx`: contact, live updates, neighbours, notes, tasks, documents (VPS file store,
  no Firebase Storage), payments, snippets, appointments (`calendarsApi`), workflows (enroll / stop / retry routes),
  companies, team, duplicate check, timeline (`vpsContactActivities` / `watchVpsContactActivities`).
- `src/components/contacts/useLargeContacts.js`, `ContactAuditLogDialog.jsx`, `MergeContactsDialog.jsx`,
  `tabs/BulkActionsView.jsx` (log removal, recipients).
- Select All and the owner / followers pickers use main's `POST /contacts/query` (ids) and `GET /assignees`; no
  duplicate routes are kept in `contactParity.js`.

Fallbacks NOT removed (outside the files changed here, or owned by another agent):
- shared libs with a Firestore branch chosen by the backend flag: `src/lib/contactsWrite.js`, `contactsData.js`,
  `contactsServer.js` (contactsQuery callable), `accountStats.js` (non-VPS branches), `crmApi.js`,
  `bulkActions.js`, `backgroundImport.js`, `firestoreCrud.js`, `hooks/useAccountTags.js`, `appointmentsStore.js`;
- child components (check their current state on main, the filters agent moved some): `BulkTagModal.jsx` (reads
  SubAccount from Firestore for tag colours), `tabs/SmartListsView.jsx`, `tabs/DuplicatesView.jsx`, `tabs/RecycleBinView.jsx` (via contactsWrite), `tasks/GHLTasksView.jsx`, `ImportWizard.jsx`,
  `CompaniesView.jsx` (companies redesign);
- the conversation panel / composer (`sendSmsMessage`, `sendEmail`, `useTwilioNumbers`, `useConversationSender`:
  agent conversations-ux), `ContactOpportunities.jsx`, `ContactContracts.jsx`, `AiInsightCard.jsx`.
These still pick the VPS for every account listed in pg_accounts; removing their Firestore branches means changing
their own page tests (recycle-bin, tag-jobs, bulk-actions run the Firebase code), which is follow-up work.
