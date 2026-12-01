# Firestore export -> PostgreSQL importer

Loads the read-only NDJSON export made by `migration/firestore/export.mjs` into the VPS schema
(`server/migrations/*.sql`) and checks the result. The export is real customer data: it stays outside git
(`C:\nirantar-migration-data\...`); reports (counts, reasons, field names, document ids of rejects) are written next to
it in `C:\nirantar-migration-data\importer-reports\`, never into the repo. The scripts print counts only.

Needs `npm install` in `server/` once (`pg`, `embedded-postgres` are taken from `server/node_modules`).

## What loads where

| Step | Firestore | PostgreSQL |
| --- | --- | --- |
| `tenancy` | Users, Agency, SubAccount, TenantLock, SystemSettings | `users` + `user_subaccount_access`, `agencies`, `sub_accounts`, `tenant_locks` (locks no longer in the export are removed), `platform_settings` via `server/src/repo/tenancy.js` |
| `companies` | Company | `companies` (`business_email` / `business_phone` / `company` fill empty columns and stay in `extra`) |
| `contacts` | Contact | `contacts`: columns as in `server/src/lib/contactModel.js`; address fields -> `address`; every other field -> `extra` |
| `recyclebin` | RecycleBin `Contact_<id>` (not expired, not merge markers) | `contacts` with `deleted_at / deleted_by / deleted_via / delete_action_id`; a contact that is live in the export stays live |
| `tags` | SubAccount `tags_meta[]` (name, colour), SubAccount `tags[]`, Tag, tags on contacts | `account_tags` (key computed by `crm_tag_key`, first spelling of the best source) |
| `activities` | Activity (all of it) | `activities` (migration 102: the one Activity table; `contact_activities` is a view) via `server/src/conversations/model.js` `activityRowFromDoc`, batched |
| `conversations` | TwilioCredentials, ConversationState, SmsInboundSeen, ScheduledMessage, CallRecording | `twilio_credentials` (secrets sealed with the target's `CREDENTIALS_KEY`, read from the VPS by `to-vps.sh`, never printed) + `phone_number_assignments`, `conversation_states`, `sms_inbound_seen` (expired skipped), `scheduled_messages` (pending ones as `canceled` unless `--keep-scheduled`), `call_recordings` |
| `workflows` | Automation, AutomationVersion, AutomationRun | `automations` (webhook secrets -> `automation_secrets`), `automation_versions`, `automation_runs` (running / waiting only unless `--all-runs`; running loads as waiting, due now) |
| `opportunities` | Pipeline, Deal (+ legacy Opportunity), OpportunityView | `pipelines` (one default per sub-account), `deals` (unknown status -> open, foreign company -> extra), `opportunity_views` |
| `intake` | Form, CustomField, MetaConnection, LeadAdsForm, LeadAdsLead | `forms`, `custom_field_defs`, `lead_ads_pages` (Page token sealed with the target's `CREDENTIALS_KEY` into `page_token_enc`, never in clear), `lead_ads_forms` (the form -> field mapping, tags, pipeline / stage the lead-ads ingestion reads; a form an admin saved on the VPS after the document's `updated_at` is kept, a form ingestion created on its own is replaced), `lead_ads_leads` (lead log + dedupe keys; nothing is queued, a lead still "processing" on Firebase loads as `error` so it can be retried) (`server/src/repo/intake.js`) |
| `sites` | Site, SitePage (+ daily counters), SiteSlug, SiteDomain (verification kept), UrlRedirect | `sites`, `site_pages`, `site_page_daily`, `site_slugs`, `site_domains`, `url_redirects` (`server/src/sites/repo.js`); SiteVisit not loaded |
| `memberships` | Course, CourseModule, Lesson, Offer, Member, MemberAccess, LessonProgress | `courses`, `course_modules`, `lessons`, `offers`, `members` (e-mail lower-cased), `member_access` (legacy `transaction_id` folded into `transaction_ids`), `lesson_progress` (`server/src/memberships/repo.js`); MemberClaim not loaded (access comes from these tables) |
| `admin` | AuditLog, Notification, SubAccountInvitations, CustomValue; ReportRollup (compared, not copied) | `audit_entries`, `staff_notifications`, `sub_account_invitations`, `custom_values` (`lib/admin.mjs`); report roll-ups recomputed from the loaded records and compared per sub-account with the exported day documents (`reportsParity` in the report; `--no-rollups` skips) |
| `activities` | Activity with a `contact_id` | `contact_activities` (whole document in `data`, text copied to `body`) |
| `calendars` | BookingCalendar, CalendarGroup, CalendarSchedule, CalendarPreferences, Appointment (blocked time is an Appointment with type `blocked`), CalendarConnections, CalendarSecrets `manage_links` | `booking_calendars`, `calendar_groups`, `calendar_schedules`, `calendar_preferences`, `appointments`, `calendar_connections` (metadata only, status `needs_reauth`: the Firebase tokens are sealed with a key the VPS does not have, people reconnect; a connection made on the VPS is never overwritten), `calendar_secrets` (manage-link key, so reminder links stay the same). `lib/calendars.mjs`; BookingSlotLock / OAuthStates are transient and skipped |
| `apps` | Document (e-signature, with `blocks`), DocumentTemplate, DocumentEvent, Review, ReviewRequest, ReputationSettings, ChatWidget, ChatSession, AIAgent, AISuggestion, AIUsage | the `app_*` document-store tables (docs/vps/APPS.md) as Firestore stored them; open documents load with auto reminders / invoice retry off, active AI agents load paused (`imported_*` keeps the Firebase value). `lib/apps.mjs`; contact files and chat messages (not exported) are not loaded |

Mapping rules (`lib/map.mjs`): ids stay the Firestore ids; text columns trimmed, `""` -> NULL; tags cleaned like the
API (trimmed, single spaces, once each ignoring case); a legacy `dnd` channel map becomes `dnd` (= `all`) +
`dnd_settings`; `company_id` only when the company exists in the same sub-account (otherwise kept in `extra`);
`agency_id` copied from the sub-account when the document has none; invalid timestamps fall back to the document's
create / update time (counted as a warning); NUL characters are removed. Firebase Storage URLs in any string (token
URLs, `storage.googleapis.com`, `gs://`) become `/api/v1/files/<object path>` (`--files-base` to change), the stable
files route of DECISIONS.md #7 / AUTH_STORAGE.md section 4; `--storage-manifest <_sync/manifest.jsonl>` counts links
whose file no longer exists.

Rejected (counted per reason, sample ids in the report): document without `sub_account_id`, sub-account not in the
SubAccount export (deleted sub-accounts; `--keep-orphans` loads them anyway), malformed path / id, activity whose
contact is not loaded or belongs to another sub-account. Skipped (not an error): activities without a contact,
expired Recycle Bin entries, merge markers, other sub-accounts when `--sub-account` is set.

Behaviour: upsert by id, only rows that changed are rewritten (`version` + 1), so re-running is safe and a newer
export applies the differences; `--prune` also deletes rows of the loaded sub-accounts that are gone from the export.
The Firestore `createTime` / `updateTime` of every loaded document go into `import_doc_versions` (collection, id,
sub-account; created by the loader, not an app table) for the delta pass before a cutover. The session runs with `crm.suppress_outbox = on` (no audit / workflow / live-update events; the report shows
`outboxEventsWritten`). Collections the exporter has not finished are skipped (listed as `notFinished`);
`--allow-partial` reads their checkpointed part.

## Commands

```
# dry run: counts, rejects, warnings, unknown fields; no database
node migration/importer/load.mjs --export C:/nirantar-migration-data/firestore/<stamp> --dry-run

# local copy in an embedded PostgreSQL kept outside git (port 54329, database nirantar_local)
node migration/importer/load.mjs --export <dir> --local-pg C:/nirantar-migration-data/pg-local --migrate
node migration/importer/verify.mjs --export <dir> --local-pg C:/nirantar-migration-data/pg-local

# VPS staging (nirantar_staging only; SSH tunnel; owner-role URL read from the VPS, never printed)
migration/importer/to-vps.sh <dir> --only tenancy,companies,contacts,recyclebin,tags
migration/importer/to-vps.sh --verify-only <dir>
migration/importer/files-to-vps.sh            # Storage mirror -> /srv/nirantar/files/staging (uid 1000, 750/640)
```

Options: `--sub-account <id>`, `--only <steps>`, `--batch 1000`, `--keep-scheduled`, `--all-runs`, `--report <file>`,
`--expect-db <name>` (stop unless connected to it); the production database `nirantar` is refused unless
`--allow-production` is given (owner decision, not yet).

`verify.mjs`: per sub-account counts export vs PostgreSQL (contacts live and in the Recycle Bin, per status, per tag,
companies, tags, activities), the same per sub-account for activities, conversation states, inbound markers, scheduled
messages, recordings, Twilio credentials, workflows, active runs, pipelines, deals, views, forms, lead-ad forms (and totals
for custom fields / Meta pages), a check that every stored auth token and lead-ads Page token is sealed, a seeded sample of activities compared
column by column and as the API document, tenancy counts, contact tags missing from the tag list, a seeded random sample
(`--sample 200 --seed 1`) compared column by column and as the API document vs the Firestore document, and search
spot checks with the API's own queries (email, phone, name: found by the filter, and in the top 20). Exit code 1 on
any difference.

`reconcile-tenancy.mjs <export-dir>`: compares the Firestore SubAccount / Agency / Users documents of the live VPS
sub-accounts (backend_config.pg_accounts) with the VPS rows, field by field; dry run by default (read-only transaction),
`--apply` copies Firestore values onto the VPS where the Firestore copy is newer. Usage and when to run it:
docs/vps/FIRESTORE_LEFTOVERS.md, "SubAccount settings". Run it before any further `--only tenancy` reload.

Tests (synthetic fixtures, real PostgreSQL): `node --test --test-concurrency=1 migration/importer/test/`.

## Per-sub-account cutover (delta)

`deploy/vps/cutover.sh` (runbook: `docs/vps/CUTOVER.md`) exports ONE sub-account READ-ONLY with
`migration/firestore/export.mjs --sub-account <id> [--since <ISO>]` (top-level collections filtered on
`sub_account_id ==`, tenancy collections whole; `--since` writes only documents with a newer `updateTime` and lists
every id seen in `<Collection>.ids` for the deletion check) and loads it with `to-vps.sh <dir> --sub-account <id>`:
documents that did not change are left alone, changed ones are rewritten, nothing else of other sub-accounts is
touched. A full per-sub-account export (no `--since`) is what `verify.mjs --sub-account` compares exactly.
