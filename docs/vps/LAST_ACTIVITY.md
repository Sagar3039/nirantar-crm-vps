# Contact "Last activity"

Owner request (2026-12): uploading fresh contacts must leave **Last activity** blank. Creating a contact is a log,
not an activity. Last activity shows only when the team or the contact actually communicated.

## The rule

`contacts.last_activity_at` / `last_activity_type` move **only** on real communication with the contact, either
direction:

| Counts | `last_activity_type` |
| --- | --- |
| SMS / MMS sent or received | `sms_outbound` / `sms_inbound` |
| E-mail sent or received | `email_outbound` / `email_inbound` |
| WhatsApp sent or received | `whatsapp_outbound` / `whatsapp_inbound` |
| Call, outbound / inbound (answered, no answer, busy) | `call_outbound` / `call_inbound` |
| Missed inbound call | `call_missed` |
| Voicemail | `voicemail` |
| Facebook, Instagram, Google Business messages, website live chat (they are conversations too) | `facebook_*`, `instagram_*`, `gmb_*`, `chat_*` |

Workflow and bulk sends are still messages the contact received, so they count. An outbound message or call that
failed outright (failed, undelivered, bounced, rejected, canceled) does not. Opt-in / opt-out logs and system rows
(`data.system`, `data.dnd_event`, `data.visibility = 'system'`) do not.

**Never** moves it: creating or importing a contact (CSV import job, API, forms, lead ads, the Firestore importer),
edits, tags, notes, tasks, payments / invoices / orders, documents, opportunities, appointments, workflow bookkeeping.
They still write their timeline rows, audit-log entries and workflow events exactly as before.

A file column "Last Activity At" in a CSV import is kept as the legacy `last_activity` field (data only); it is never
shown as Last activity.

## Where the rule lives

| Place | What |
| --- | --- |
| `server/src/lib/lastActivityRule.cjs` | The rule (`lastActivityKind`, `countsAsLastActivity`, `isLastActivityType`). |
| `server/src/events/handlers.js` `lastActivityHandler` | Outbox `activity.created` / `message.created` -> moves the contact forward (only ever forward). |
| `server/src/apps/fb/lastActivity.cjs` | Vendored helpers (`touchLastActivity`, `lastActivityPatch`): refuse non-communication types. Live chat uses them. |
| `server/src/apps/store.js` | Contact writes of vendored code: `last_activity_*` only for communication types. |
| `server/src/documents/vendor/context.cjs` | Document events no longer touch it. |
| `crm_last_activity_kind()` (migration `999x_last_activity_communication_only.sql`) | The same rule in SQL, for the backfill. `server/test/lastActivity.test.js` checks that JS and SQL agree. |
| `src/lib/lastActivity.js` | Browser: reads `last_activity_at` only (no legacy fields, no created / updated time), labels the type. |

Every view reads that one field and shows a blank (`—`) when it is NULL: the sub-account Contacts table and its
"Last Activity" sort (server `sort=last_activity_at`, NULL last when newest first), smart-list conditions on Last
Activity, the agency Contacts page (`ContactsTab`), and the AI assist contact summary. The lists no longer patch the
value from the newest timeline row in the browser.

## Backfill (existing contacts)

`server/src/ops/lastActivityBackfill.js` recomputes every contact from its newest qualifying message or call, and sets
NULL when there is none.

* One sub-account at a time, contacts in id order, **5,000 per transaction** (index `contacts_account_id`).
* Resumable: the cursor is saved in `last_activity_backfill` with each chunk; a crash or redeploy resumes there.
* Idempotent: a second run computes the same values and writes nothing.
* Quiet: no outbox events (no audit rows, no workflow "contact updated" triggers, no SSE flood); `updated_at` is
  untouched.
* A value the live handler set in the last minute that is newer than the computed one is kept (a message that arrived
  while the chunk ran).

### On deploy

The worker (`node src/worker.js`) starts the backfill in the background once, for every sub-account not yet done under
the current `RULE_VERSION`, under an advisory lock (two workers never run it together). Progress is logged as
`[last-activity] <subAccountId>: N contacts checked, M changed`. Set `LAST_ACTIVITY_BACKFILL=off` on the worker to skip
it.

### By hand (as a job)

```sh
cd server
npm run migrate                                     # adds crm_last_activity_kind, the index and the progress table
npm run backfill:last-activity                      # every sub-account not done yet
npm run backfill:last-activity -- --account <id>    # one sub-account (repeat --account for more)
npm run backfill:last-activity -- --force           # start again from the first contact (all, or the --account ones)
npm run backfill:last-activity -- --chunk 2000      # smaller transactions
```

With Docker on the VPS (in `/opt/nirantar/deploy`): `docker compose exec worker node src/ops/lastActivityBackfill.js --account <id>`.
Exit code 2 means another backfill holds the lock (the worker's); wait and run again.

Progress: `SELECT sub_account_id, scanned, changed, done_at FROM last_activity_backfill ORDER BY updated_at DESC;`

After a Firestore import (`migration/importer`), run the backfill with `--force` for the imported sub-accounts: the
importer copies the old Firebase value, which followed the old rule, and loads activities without outbox events.
