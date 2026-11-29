# Nirantar CRM on the VPS: design

Status: draft for the owner, 2026-11-29. Scope: the whole move from Firebase to the Hostinger VPS, with contacts and
companies (the first module) in detail. Code: `server/` (API, schema, tests), `src/lib/contactsApi*.js` (front-end
adapter). Server set-up (Docker Compose, Caddy, hardening, backups) is owned by the infra work in `deploy/vps/`; this
document states what the API needs from it. The Firestore data inventory and export tooling live under `migration/`.

Hard rule for all of this: the live Firebase project `nirantarcrm` is never written to. The VPS reads it (ID-token
checks, profile reads, the one-time export) and nothing else.

---

## 1. Target architecture

```
 browser (Vite build, served by Caddy)
   |  Firebase Auth sign-in (unchanged)
   |  HTTPS + Bearer <Firebase ID token>                     SSE (ticket)
   v                                                          ^
 Caddy :443  (TLS, HTTP/2, gzip, security headers, /metrics internal only)
   |
   +--> api (Node 22, Fastify)  --pg pool-->  PostgreSQL 17  <--LISTEN/NOTIFY-- api (SSE hub)
   |        | verifyIdToken (Google public keys)                    ^
   |        | tenancy (users, sub_accounts, locks) in PostgreSQL     |
   |                                                                 |
   +--> worker (same image)  --claims outbox rows--------------------+
            handlers: audit log, last activity, (later) workflows, counters, ...
```

One VPS (4 vCPU, 16 GB, 200 GB NVMe, Mumbai). Everything that touches PostgreSQL runs on it, so a request is one
sub-millisecond hop to the database instead of a US round trip (Cloud Functions run in us-central1 / us-east1 / us-west1;
Mumbai to us-central1 is about 230 ms per round trip, and a list request used to make several).

Why these pieces:

| Choice | Why |
| --- | --- |
| PostgreSQL 17 | System of record; `pg_trgm` for substring search, JSONB for the many per-tenant fields, LISTEN/NOTIFY for live updates, mature backup and replica tooling. |
| Fastify on Node 22 | The team already writes Node (functions/); Fastify is fast, schema-friendly and has `inject()` for tests. |
| Docker Compose (postgres, api, worker, caddy) | One file describes the whole server, images are pinned, the same compose runs on the Mac mini staging box. systemd units were the alternative: fewer layers, but every Node / Postgres upgrade becomes hand work and staging drifts from production. Compose with `restart: unless-stopped` is managed by systemd through the Docker service, which is enough on one box. |
| Caddy | Automatic Let's Encrypt certificates, sane TLS defaults, a 20-line config; also serves the Vite build later (Firebase Hosting replacement). |
| SSE, not WebSocket | Updates only flow server -> browser; SSE is plain HTTP through Caddy, reconnects by itself and resumes with `Last-Event-ID`. |

Docker note found while inspecting the VPS (read-only): Docker publishes container ports past `ufw`. Only Caddy may
publish ports (80/443); PostgreSQL must not publish 5432 (it is reached on the compose network), otherwise ufw rules
give a false sense of safety.

---

## 2. Data model: contacts and companies

Full DDL: `server/migrations/001_contacts_companies.sql`, `002_outbox.sql`. Highlights:

* **Ids stay the Firestore document ids** (20-char base62). Conversations, deals, notes, appointments and activity
  that still live in Firestore keep pointing at the right contact during the strangler period. New rows get the same
  kind of id (`src/lib/ids.js`).
* **Tenant scope**: every row has `sub_account_id` (and a copied `agency_id`); every index starts with
  `sub_account_id`; every query filters on it first. `agency_id` is never trusted for access (the SubAccount record is,
  like `docAgency()` in firestore.rules). A contact can only reference a company of the same sub-account: composite
  foreign key `(sub_account_id, company_id) -> companies (sub_account_id, id)`.
* **`contacts`**: typed columns for what lists, filters, search and permissions use (names, email, phone,
  `company_name` (= Firestore `company`), `company_id`, `status`, `source`, `tags text[]`, `assigned_to`, DND, timestamps,
  `version`), `address jsonb`, `custom_fields jsonb` (`{ <CustomField id>: value }`, exactly as Firestore stores it),
  `import_lists text[]`, and `extra jsonb` for every other Firestore field so nothing is lost on import. The API
  returns the same document shape the React app already uses (`company`, `created_date`, address fields at the top).
* **Generated search columns** (kept by PostgreSQL): `tag_keys` (tags trimmed, single-spaced, lower case: "Lead",
  "lead " and "LEAD" are one tag, as in `accountTagList.js`), `email_key`, `phone_tail` (last 10 digits),
  `search_text` (names + email + company + phone digits, lower case).
* **Indexes**: keyset list indexes `(sub_account_id, created_at DESC, id DESC)` and per status / updated / last
  activity / assignee / first name, all partial `WHERE deleted_at IS NULL`; GIN `tag_keys`; GIN trigram on
  `search_text`; exact lookups on email and phone tail (duplicates, imports, inbound SMS matching); a Recycle Bin index.
* **Soft delete = Recycle Bin**: `deleted_at / deleted_by / deleted_via / delete_action_id`. Restore clears them;
  "Delete forever" hard-deletes; the worker purges rows deleted more than 30 days ago (same retention as the Firestore
  `RecycleBin` TTL). Deleted contacts keep their id, so restoring re-attaches their history (the Firestore version
  copies the document into `RecycleBin/Contact_<id>`; here it simply stays in place).
* **`companies`**: name, website, phone, email, industry, address, custom fields, extra, soft delete. Renaming a company
  updates `company_name` on its linked contacts; deleting it unlinks them (they keep the name as text).
* **`account_tags`**: the sub-account tag list (Settings > Tags and tag suggestions), kept in the same transaction as
  the contact write (replaces `SubAccount.tags_meta` maintenance in the audit trigger).
* **`activities`** (one table for the whole Activity collection since migration 102; `contact_activities` is a writable
  compatibility view over it): notes and the activity the contact page needs (`last_activity_*` is server-only, as in
  firestore.rules `contactServerKeys`). The full Activity / Conversation history moves with the conversations module.
* **Ownership / assignment**: `assigned_to` (Users uid). See section 6 for "only assigned data".
* **Optimistic concurrency**: `version` increments on every write; `PATCH` with `If-Match: <version>` returns 409 when
  someone else saved first.

Scale check: the tests load 20,000 contacts into one sub-account and walk all 100 pages by cursor, filter, sort by
name and search in well under a second each on a laptop. FranNest (79k now, 160k+ expected) is about 300 MB of table
+ index on disk: it fits in RAM many times over on the 16 GB VPS. Keyset pagination makes page 4,000 as fast as page 1
(no OFFSET). `count(*)` for a whole sub-account is an index-only scan (tens of ms at 160k); the API only counts when
asked (`total=1`, first page).

---

## 3. API surface (v1)

All under `/v1`, JSON, `Authorization: Bearer <Firebase ID token>`. Errors: `{ error: { code, message } }` with the
codes the app already shows (`permission-denied`, `not-found`, `invalid-argument`, `conflict`, `locked`, `maintenance`).

| Method and path | What | Permission (Firebase equivalent) |
| --- | --- | --- |
| `GET /accounts/:a/contacts` | list; `q, status, source, tag (any), tags_all, assigned_to, company_id, import_list, has_email, has_phone, created_after/before, sort (created_date, updated_at, last_activity_at, first_name, last_name, email, company), direction, limit (<=200), cursor, total=1` -> `{ contacts, nextCursor, total? }` | access to the sub-account (canReadTenantDoc) |
| `GET /accounts/:a/contacts/count` | same filters -> `{ total }` | read |
| `GET /accounts/:a/contacts/search?q=` | best 20 for pickers / top-bar search (prefix matches first, then trigram similarity) | read |
| `POST /accounts/:a/contacts/lookup` | `{ ids }` -> contacts (getContactsByIds) | read |
| `GET /accounts/:a/contacts/:id` | one contact | read |
| `POST /accounts/:a/contacts` | create (`created_source: "import"` also needs Import) | contacts create |
| `PATCH /accounts/:a/contacts/:id` | partial update; `custom_fields.<id>` / `dnd_settings.<k>` dotted keys merge; `If-Match` | contacts edit |
| `DELETE /accounts/:a/contacts/:id` | soft delete | contacts delete (explicit grant) |
| `POST /accounts/:a/contacts/bulk/tags` | `{ op: add or remove, tags, ids or filters }`, chunked (2,000 per transaction) | edit + My Staff "bulk actions" |
| `POST /accounts/:a/contacts/bulk/delete` | `{ ids }` | delete + bulk actions |
| `GET /accounts/:a/recycle-bin/contacts`, `POST .../restore`, `POST .../purge` | Recycle Bin | delete; purge = sub-account admin |
| `GET /accounts/:a/contacts/:id/activities`, `POST .../notes` | notes / activity | read / edit |
| `GET /accounts/:a/tags` | tag list | read |
| `GET, POST /accounts/:a/companies`, `GET, PATCH, DELETE /accounts/:a/companies/:id` | companies (cursor by name or date, `q`, `contact_count`) | contacts permissions, as firestore.rules `match /Company` |
| `POST /accounts/:a/companies/:id/contacts`, `POST .../contacts/unlink` | `{ contactIds }` link / unlink | contacts edit |
| `POST /stream-tickets` `{ accountId }`, `GET /accounts/:a/stream?ticket=` | live updates (section 4) | read |
| `GET /healthz`, `GET /metrics` | health, Prometheus text | none / internal |

| `POST /accounts/:a/contacts/:id/tags` | `{ add, remove }` on one contact (arrayUnion / arrayRemove) | contacts edit |
| `POST /accounts/:a/contacts/merge` | `{ primaryId, duplicateIds, fieldChoices }` (mergeContacts callable) | edit + delete |
| `PATCH, DELETE /accounts/:a/contacts/:id/notes/:noteId` | edit / delete a note | contacts edit |
| `POST /accounts/:a/jobs/contacts` | bulk `delete / add_tags / remove_tags / set_field` over `ids` or `filters` (+ `schedule` "scheduled") | edit or delete + bulk actions |
| `POST /accounts/:a/jobs/recycle-bin` | `restore / purge` (ids), `restore_bulk_action`, `empty` | delete; purge / empty = admin |
| `POST /accounts/:a/jobs/tags` | Settings > Tags `rename` / `delete` on every contact | contacts edit |
| `POST /accounts/:a/jobs/imports`, `POST .../jobs/:id/rows`, `.../commit` | CSV import (`kind` contacts / companies): rows in parts of 1,000, live on commit | create + import (+ edit for update modes) |
| `POST /accounts/:a/jobs/:id/cancel`, `GET /accounts/:a/jobs`, `GET .../jobs/:id`, `GET /jobs/:id` | jobs (BulkAction-shaped records) | read; cancel = starter or admin |

Server jobs (`migrations/004_jobs.sql`, `src/jobs/runner.js`, `src/jobs/handlers.js`): a `jobs` row is the BulkAction
record, `job_items` what it works through. The worker claims one job with a lease (FOR UPDATE SKIP LOCKED) and runs
chunks; each chunk's writes, cursor and counters commit together, so a crash resumes exactly where it stopped. Failed
chunks retry with backoff, then the job fails. Job changes are outbox events (`entity_type: job`) so the tray updates
live. Not on PostgreSQL yet: drip schedules, "add to workflow" (the workflow engine is on Firebase), the import's
workflow enrolment and Activity entry (the browser writes the import's SmartList).

**Opportunities** (`migrations/301_opportunities.sql`, `src/routes/opportunities.js`, `src/repo/deals.js`,
`src/lib/dealModel.js` = server mirror of `src/lib/pipelineOps.js`): permission module `opportunities` (aliases
`view_deals`, `create_deals` / `edit`, `edit_deals`, `delete_deals`; delete needs an explicit true). "Only assigned data"
limits every read and write to deals the person owns or follows (DECISIONS.md #1); new deals are theirs; pipeline
deletes and stage jobs are refused for them.

| Method and path | What |
| --- | --- |
| `GET /accounts/:a/pipelines` (`?summary=1`), `POST`, `PATCH /:id` (`moves` -> stage job), `POST /:id/default`, `DELETE /:id` | pipelines; the first read creates the three defaults |
| `GET /accounts/:a/pipelines/:id/board` | per stage `{ stage_id, count, total, weighted, deals (first per_stage), nextCursor }` in 2 queries; filters as the board (status, owner incl. `__me` / `__unassigned`, follower, tag, source, lost_reason, value_min/max, created_/stage_changed_/close_ from/to, stale, q, custom) and sort (created, updated, value, name, contact, owner, source, status, days_in_stage, close_date) |
| `GET /accounts/:a/deals` (same filters + `pipeline_id`, `stage_id`, `contact_id`, `orphans`, cursor, `total=1`), `POST .../lookup`, `GET/PATCH/DELETE /:id`, `POST /:id/move` | deals; `If-Match` version |
| `GET/POST /accounts/:a/deals/:id/contacts`, `POST .../contacts/unlink`, `GET /accounts/:a/contacts/:id/deals` | more contacts on a deal |
| `GET/POST /accounts/:a/opportunity-views`, `PATCH/DELETE /:id` | saved filters (OpportunityView rules) |
| `POST /accounts/:a/jobs/opportunities` (`update` kind status / stage / pipeline / owner / tags, `delete`, `create_from_contacts`), `POST .../jobs/pipelines` (`move_pipeline`, `deletePipeline`), `POST .../jobs/opportunity-imports` (+ generic rows / commit / cancel) | server jobs (BulkAction-shaped, module "opportunities") |

**Public intake** (`migrations/302_public_intake.sql`, no sign-in, own Fastify scopes in `src/routes/intake.js`):
`POST /submitForm`, `GET /sitesPublic/form` (forms, surveys, site forms; `src/routes/publicForms.js`), the public REST API
with API keys (`/v1/contacts`, `/v1/opportunities`, `/v1/pipelines`; `src/routes/publicApi.js`, keys managed at
`/v1/agencies/:id/api-keys`), Meta lead ads (`/hooks/meta/leadgen`, `src/leadAds/*`). Every contact they write goes
through `repo/contacts.js` (outbox contact.*), deals through `repo/deals.js` (outbox deal.*); submissions emit
form_submission.created, saved leads lead_ad.saved. Rate limits are fixed one-minute windows in `rate_limits`.

**Calendars** (`migrations/401_calendars_core.sql`, `402_calendars_sync.sql`, `src/calendars/*`, details in
[CALENDARS.md](CALENDARS.md)): booking calendars, groups, schedules, preferences, appointments and blocked time under
`/v1/accounts/:a/...` (module `calendars`), public booking pages and manage links under `/v1/public/...`, reminders and
Google / Outlook sync in the worker (both off until switched on), `appointment.*` outbox events for the workflow engine.

Not yet (later rounds): smart-list conditions and the other `contactsQuery` actions (duplicates, facets, CSV export),
custom field definitions.

---

## 4. Live updates

The app uses Firestore `onSnapshot` today. Replacement:

1. Every write to `contacts`, `companies`, `activities` fires a row trigger that inserts an **outbox** row in
   the same transaction (section 5), and an outbox trigger calls `pg_notify('crm_outbox', <sub_account_id>)`.
   PostgreSQL folds identical payloads in one transaction, so a bulk tag of 79,000 contacts is one notification.
2. Each API process holds one `LISTEN crm_outbox` connection (`src/events/hub.js`). On a notification for a sub-account
   that has open streams it reads the outbox rows it has not sent (looking back 1,000 ids, because ids are assigned
   before commit and can become visible out of order) and writes SSE `change` events
   `{ id, topic, entity_type, entity_id, changed }`. Ids only, never field values: the browser re-reads the record
   through the API, which applies the permissions.
3. More than 500 new events at once, or a lost LISTEN connection -> one `resync` event (the page reloads its list).
4. `EventSource` cannot send an Authorization header, so the browser first gets a 60-second HMAC-signed ticket
   (`POST /v1/stream-tickets`), and access is checked again when the stream opens. Reconnects send the last event id
   (`Last-Event-ID` or `?last_event_id=`) and missed events are replayed from the outbox.
5. Front end: `contactsApi.subscribeAccount()` shares one stream per sub-account across the page;
   `watchContact()` is the drop-in for `onSnapshot(doc(db, "Contact", id))` on the contact page.

Capacity: an SSE stream is an idle socket; a few thousand open tabs is nothing for one Node process. Caddy must not
buffer the stream (`flush_interval -1` on the API route; the API also sends `X-Accel-Buffering: no`).

---

## 5. Events: outbox and worker (replacing Firestore triggers)

Inventory (counted in `functions/src`, approximate): **164 callables, 42 HTTP endpoints, 22 scheduled jobs and about
45 Firestore triggers** (272 entries in `entryPoints.json`). For contacts the triggers that matter are
`auditContactWrite` (audit log, Recycle Bin copy on delete, new tags into the tag list) and `automationOnContactWrite`
(workflow triggers contact_created / contact_updated / tag added, report roll-ups, the "Contact created" timeline
entry, sync to linked deals), plus `automationOnActivityWrite` (last activity).

Design (`server/migrations/002_outbox.sql`, `src/events/worker.js`, `src/events/handlers.js`):

* **Triggers, not application code, write the outbox**, so no write path can forget an event (API, psql fix,
  migration script, future modules). Row: topic (`contact.created | updated | deleted | restored | purged`, `company.*`,
  `activity.created`), entity, `changed` column names, `before` / `after` JSON, `actor` (from
  `set_config('crm.actor', ...)` that the API sets per transaction), timestamps, attempts, error.
  Writes that change nothing produce no event. `crm.suppress_outbox = on` (only the one-time import) produces none,
  like `skip_automation` on imports.
* **Worker** (second container, same image): claims batches with `FOR UPDATE SKIP LOCKED` (several workers never take
  the same event), runs each matching handler inside a SAVEPOINT and records it in `outbox_deliveries`, so a retry only
  re-runs the handlers that failed. Database handlers are exactly once; handlers that call out (HTTP, e-mail) are at
  least once and must be idempotent on `event.id`. Backoff `2^attempts` s (max 15 min); after 10 attempts the event is
  parked and counted as dead in `/metrics`. Wakes on NOTIFY, polls every 2 s as a fallback. Housekeeping hourly:
  Recycle Bin older than 30 days, delivered events older than 7 days.
* **Handlers now**: `audit` (into `audit_log`), `last_activity`, optional `forward` (signed POST of events to a URL,
  e.g. a bridge that feeds the existing workflow engine during the transition).
* **Handlers next** (with the workflows module): workflow trigger detection (port `engine.detectContactEvents`),
  report roll-ups, "Contact created" timeline entry, contact -> deal sync. Ordering is per sub-account by outbox id;
  a handler that needs strict per-contact ordering processes events of one entity in id order (the claim query orders
  by id).

---

## 6. Auth and permissions

* **Identity**: Firebase Auth stays. The API verifies the ID token with `firebase-admin` `verifyIdToken` (signature
  against Google's public keys; no write ever). Website-chat tokens (`chat_session`, uid `chat_...`) are refused.
* **Profile and tenant data** live in PostgreSQL (`server/migrations/003_tenancy.sql`: `users`,
  `user_subaccount_access`, `agencies`, `sub_accounts`, `tenant_locks`, `platform_settings`), loaded from the read-only
  Firestore export of `Users`, `Agency`, `SubAccount`, `TenantLock`, `SystemSettings` (DECISIONS.md #8: no service
  account, the API never reads Firestore). The token check uses Google's public certificates only
  (`server/src/auth/firebase.js`). Reads cached 30 s (DECISIONS.md #5). Until tenancy writes move too, the tables
  must be re-loaded from a fresh export whenever roles / invitations change in Firebase (docs/vps/ROADMAP_STATUS.md).
* **Rules** (`server/src/auth/permissions.js`, a port of `functions/src/lib/guard.js` + the Contact / Company blocks of
  `firestore.rules`, covered case by case in `server/test/permissions.test.js`):
  * active profile with a known role (`requireActiveUser`);
  * sub-account access (`requireAccountAccess`): platform admin anywhere; agency owner of the sub-account's agency;
    the server-stamped `owner_uid`; an explicit `subaccount_access[id]` invitation; staff / viewer / sub-account admin
    assigned in `assigned_subaccounts` within their agency; never orphans, never another agency; "disabled in this
    sub-account" blocks;
  * module permission (`requirePermission`): admins pass; viewers (scoped role first) read only; staff: module on and
    key not false, **delete needs an explicit true** (`delete_contacts` or legacy `delete`); aliases as in
    `ACTION_ALIASES`; imports also need "Import contacts"; bulk actions need the `bulk_actions` checkbox; "Delete
    forever" needs a sub-account admin;
  * billing locks (`TenantLock`) and maintenance mode as in the rules.
* **"Only assigned data"**: in the Firebase version `restrict_assigned_data` limits **opportunities only**; contacts are
  not limited. The API mirrors that by default and can also limit contacts (`RESTRICT_ASSIGNED_CONTACTS=true`: lists,
  reads, edits and deletes only `assigned_to = uid`; new contacts are assigned to their creator). Owner decision.
* Later phase: own identity (section 9, phase 14).

---

## 7. Migration plan for contacts and companies

Per sub-account, strangler style; Firestore stays the source of truth for a sub-account until it is cut over.

1. **Schema up** on the VPS; API deployed with no front end pointing at it.
2. **One-time read-only export** (tooling in `migration/`): stream `Contact`, `Company`, `RecycleBin` (contacts),
   the tag list and notes of one sub-account from Firestore with a read-only service account (ordered by document id,
   in ranges, as `contactsQuery` already does), map with the same field mapping as `contactModel.js`, and `COPY` into
   PostgreSQL inside a transaction with `crm.suppress_outbox = on`. Verify: counts per sub-account, per status, per
   tag; 200 random contacts compared field by field; search spot checks.
3. **Dry runs** on the Mac mini / a staging database for FranNest (79k): measure export time and API latency.
4. **Cutover of one sub-account** (start with the "Testing" sub-account, then small real ones, FranNest last):
   announce a 15-minute window; put the sub-account into a write freeze (a `TenantLock` style marker the Firebase
   rules already honour, set by the owner, not by this project); final delta export (documents with `updated_at`
   after the first export, plus deletions); flip the flag for that sub-account (`VITE_CONTACTS_PG_ACCOUNTS`, later a
   server-side per-account switch so no rebuild is needed); lift the freeze.
5. **Rollback**: flip the flag back. Writes made on PostgreSQL meanwhile are exported back only if the owner wants
   (a reverse export script is possible because the shapes match; it would be a deliberate, owner-run step).

**Writes (done)**: every contact / company write of the front end goes through `src/lib/contactsWrite.js`
(router + PostgreSQL side in `contactsWriteModel.js`, tested in `tests/contacts-write.test.js`, which also fails when a
page writes Contact / Company itself). Server-side Firebase writers (workflows, inbound SMS matching, forms, public
API, opportunity imports) still write Firestore and must move before a sub-account is cut over.

**Writes during the transition (previous round)**: this round's front-end adapter switches the READ paths (list, search, detail with
live updates, companies list). The pages' writes (`updateDoc("Contact", ...)` in ContactDetail, AccountContacts,
imports, bulk jobs, workflows, the public API, inbound SMS matching) still go to Firestore. So a sub-account may only be
switched after its write paths are switched too (next round: route `_addDoc / _updateDoc / _deleteDoc` for Contact and
Company through `contactsApi`, then the server-side writers). Until then the flag is for staging with migrated data.

Front-end flag: `VITE_CONTACTS_BACKEND=postgres` + `VITE_CRM_API_URL` (+ optional `VITE_CONTACTS_PG_ACCOUNTS`);
default `firestore`, so nothing changes for anyone until it is set. Code: `src/lib/contactsApiModel.js` (pure, tested
in `tests/contacts-backend.test.js`), `src/lib/contactsApi.js`; hooked into `contactsData.js` (count, search, by ids),
`useLargeContacts` (list pages by cursor), `AccountContacts` (always paged on PostgreSQL), `ContactDetail` (read + live
stream + companies) and `CompaniesView`.

**Running the server tests** (real PostgreSQL, no Docker needed): `cd server && npm install && npm test`. Without
`TEST_DATABASE_URL` the tests start PostgreSQL 17 from the `embedded-postgres` package (cluster kept in
`server/.pgtest`, first run ~20 s); with `TEST_DATABASE_URL=postgres://...` they create a fresh database on that server
(the VPS, CI, a Docker postgres). Each test file gets its own database with all migrations applied.

---

## 8. Operations (requirements on deploy/vps)

* **Layout**: compose services `postgres` (17, volume on NVMe, not published), `api` (x1 now, x2 later behind Caddy),
  `worker` (x1), `caddy` (80/443). Secrets in a root-only `.env` and a mounted read-only service-account JSON; nothing
  secret in git (`server/.env.example`). PostgreSQL tuned for 16 GB: `shared_buffers 4GB`,
  `effective_cache_size 10GB`, `work_mem 32MB`, `maintenance_work_mem 1GB`, `max_connections 100`, WAL compression on.
  Separate roles: `crm_owner` (migrations), `crm_api` (DML only), `crm_backup` (read).
* **Backups**: nightly `pg_dump -Fc` compressed and copied off the server (target chosen by the owner: Backblaze B2 /
  Cloudflare R2 / AWS S3 in ap-south-1 / Hostinger backup storage), 14 daily + 8 weekly + 12 monthly; plus continuous
  WAL archiving with pgBackRest or WAL-G to the same bucket for point-in-time recovery (RPO minutes instead of a day).
  Encrypt before upload. **Restore drill monthly**: restore the latest dump into a scratch database, run
  `server/` tests' smoke checks and row counts, record the time taken (RTO target: under 1 hour).
* **Monitoring**: uptime check from outside on `/healthz` (UptimeRobot / Better Stack, alert to WhatsApp / e-mail);
  `/metrics` (outbox pending / oldest age / dead, SSE streams, pool waiting) scraped by a small Prometheus + Grafana or
  Netdata on the box; alerts: disk > 80 %, outbox oldest pending > 5 min, dead events > 0, backup older than 26 h,
  certificate expiry < 14 days. Logs: Docker json-file rotation (already configured on the VPS: 10 MB x 3).
* **Path to a replica**: streaming replication to a second small VPS (or the Mac mini over WireGuard) with
  `pg_basebackup`; read-only queries (reports, exports) can go there; failover manual at first (promote + switch
  `DATABASE_URL`). Managed PostgreSQL is the alternative if the owner prefers paying over operating.
* **Security hardening** (infra agent's `harden.sh`): non-root deploy user, SSH keys only (note: on the VPS today
  `PasswordAuthentication` is effectively **yes** because `50-cloud-init.conf` is read before
  `60-cloudimg-settings.conf`, and root login is allowed), ufw 22/80/443 only (and Docker not publishing other ports),
  fail2ban, unattended upgrades, timezone Asia/Kolkata. App level: CORS allow-list, ID token on every call, statement
  timeout 30 s, request body limit 2 MB, ids validated, all SQL parameterised, LIKE wildcards escaped, Authorization
  header redacted from logs, rate limiting at Caddy (per IP) and per uid later.

---

## 9. Whole-system roadmap (everything off Firebase, over time)

Order follows dependencies: what everything else reads (tenancy, identity) must be served by the VPS before Firebase
can be switched off, but it is safest to move it late, after the team has run PostgreSQL in production on simpler
modules. Firebase Auth stays until the end. Collections are those in `firestore.rules` (about 180); the detailed
inventory and export tooling are in `migration/`.

| Phase | Module (Firestore collections; function groups) | Replacement on the VPS | Data move | Cutover | Risk |
| --- | --- | --- | --- | --- | --- |
| 0 | Platform: server, backups, monitoring, CI | Compose, Caddy, pg, worker | none | now | low |
| 1 | **CRM core**: Contact, Company, RecycleBin, Tag, TagCategory, CustomField, CustomValue, SmartList, QuickNote, Task, Activity (contact part); contacts/ (contactsQuery, imports, tag jobs), recycleBin/, bulkJobs (contact ops), wave/audit (contact) | this round's API + worker; then imports and bulk jobs as worker jobs, smart-list conditions in SQL, duplicates / merge, export | per sub-account export + delta | per sub-account flag | medium (largest data, most screens) |
| 2 | **Opportunities**: Pipeline, Deal / Opportunity, OpportunityView; opportunities/, automation deal sync | tables + API; "only assigned data" filter in SQL | per sub-account | flag | medium |
| 3 | **Conversations, SMS, voice**: Conversation, Message, messages, ConversationState, SmsMessageLog, SmsQueue, SmsTemplate, Snippet*, ScheduledMessage, CallRecording*, WhatsApp*, ChatSession, ChatWidget; conversations/, sms/, twilio*.js, voiceWebhooks, smsWebhooks, recordings, push | API + SSE inbox; webhook endpoints on the VPS (Twilio, Meta, WhatsApp, Exotel/DLT) | messages by sub-account (largest table after contacts: partition `messages` by month) | **Twilio / Meta webhook URLs repointed per number** to `https://api.<domain>/hooks/...`; keep the Firebase webhook running for unmigrated numbers | high: inbound messages must not be lost; run both endpoints, dedupe on provider message id |
| 4 | **Email**: EmailSettings, EmailDomain, EmailTemplate, EmailReplyRoute, EmailDailyStats, SendgridEvent, NotificationEmail; email.js, mailbox.js, platformEmail, authEmail, growth/emailEvents | worker jobs sending through **AWS SES** (keyless role already planned; from no-reply@frannest.com; sandbox exit pending), SES events via SNS -> HTTPS endpoint | stats and templates | per sub-account | medium: SES production access and DKIM per domain |
| 5 | **Automations / workflows**: Automation, AutomationRun, AutomationVersion, AutomationSecret, TriggerLink*, Folder; automation/ (triggers, engine, callables), scheduled steps | workflow engine as worker handlers on the outbox + a job table with `run_at` (delays, waits); `FOR UPDATE SKIP LOCKED` queue | definitions copied; running runs drained on Firebase, new runs start on the VPS | per sub-account after its CRM + conversations are on the VPS | high: behavioural parity; replay tests from production logs |
| 6 | **Calendars / bookings**: BookingCalendar, CalendarGroup, Appointment, CalendarSchedule, CalendarPreferences, CalendarConnections, CalendarSecrets, OAuth*; calendarBooking, calendarSync, calendar/reminders | API + public booking endpoints + Google / Microsoft sync jobs on the worker | per sub-account; OAuth tokens re-encrypted with a VPS key | per sub-account; public booking links keep their URLs via Caddy rewrites | medium (external sync, time zones) |
| 7 | **Marketing / campaigns, social, reputation, lead ads**: Campaign*, AdCampaign, Social*, Review*, ReputationSettings, LeadAds*, Affiliate, UrlRedirect; marketing.js, bulkMessaging, social/, leadAds/, growth/reputation, tracking.js | worker jobs; Meta / Google OAuth apps get new redirect URIs | per sub-account | per sub-account | medium |
| 8 | **Sites, forms, memberships, documents**: Site*, SitePage, Form, FormSubmission, CountdownTimer, Course*, Lesson*, Member*, Membership, Document*, DocumentTemplate; sites/, growth/memberships, documents/ | API + public rendering behind Caddy (custom domains with on-demand TLS) | per sub-account | custom domains re-pointed (CNAME to the VPS) | high for custom domains (DNS changes by customers) |
| 9 | **Payments** (Razorpay chosen; Stripe legacy): Pay*, Payment, Wallet*, SaaS*, Offer, Billing* (agency billing); billing/, wave/payments | Razorpay webhooks on the VPS (verify signature), invoices as worker jobs; Stripe kept read-only for legacy subscriptions until they end | per agency | webhook URL switch in the Razorpay dashboard; reconcile daily for a month | high: money; idempotency on provider event id, double-entry ledger table |
| 10 | **Tenancy, users, team, billing locks**: Agency, SubAccount, Users / User, SubAccountInvitations, AccessRequest, TenantLock, SystemSettings, BrandSettings, ApiKey, RateLimits; auth.js, agencies.js, access/, billing locks, dataRights, accountExport, snapshots | tables + API; the API stops reading Firestore profiles (permissions read PostgreSQL); invitations and team pages move | all at once (small) | one platform-wide window | high (everything depends on it; do it when the team is fluent) |
| 11 | **Storage / media**: MediaFile, MediaFolder, MediaConnection, recordings, document files (Firebase Storage) | S3-compatible object storage (Cloudflare R2 or Backblaze B2; or MinIO on the VPS disk for a start) + signed URLs; CDN in front (Cloudflare) | copy objects with rclone, keep paths; rewrite stored URLs | per sub-account, or all at once with a URL redirect from old to new | medium (many stored URLs inside documents and messages) |
| 12 | **Scheduled jobs** (22 `onSchedule`): billing ticks, reminders, report roll-ups, cleanups, sync | worker cron (one leader via `pg_try_advisory_lock`), or systemd timers calling the worker | n/a | with their module | low |
| 13 | **Hosting**: Firebase Hosting rewrites, `functionsBaseUrl`, `functionRegions.json` routing | Caddy serves the Vite build (`/`), API under `api.` subdomain; SPA fallback, cache headers, `/sw.js` no-cache | n/a | DNS switch (low TTL a day before) | low |
| 14 | **Identity** (last): Firebase Auth | own auth: argon2id password hashes, sessions or short JWT + refresh, OTP login (existing otp.js flow), Google sign-in via OIDC | `firebase auth:export` (includes scrypt hashes; the project's hash parameters come from the Firebase console) -> verify old scrypt hashes on first login and re-hash with argon2id | all users at once, old tokens accepted for a grace period | high: sign-in for everyone; rehearse on staging with a copy of the export |

Rules for every phase: read-only exports from Firebase; dual-running webhooks where external systems call in; the
outbox is the only way events leave a write; a flag per module (and per sub-account where data is per tenant);
rollback = flip the flag back; each phase ends with Firebase functions for that module switched off in the FIREBASE
project by the owner (never by this project).

---

## 10. Risks

1. **Split writes during the transition** (section 7): a sub-account must have all its contact writers switched
   before its flag flips. Mitigation: switch writers first, keep the flag per sub-account, freeze window at cutover.
2. **Behavioural drift in permissions**: Firebase rules change; the port must follow. Mitigation: the permission tests
   name each Firebase rule; changing `guard.js` should come with the matching change in `permissions.js`.
3. **Single server**: disk or host failure. Mitigation: off-site dumps + WAL archive, monthly restore drill, replica
   later; target RPO 15 min (with WAL archiving), RTO 1 hour.
4. **Workflow parity** (phase 5) is the largest behavioural risk; plan replay tests.
5. **Firestore reads for profiles** add 50-150 ms (Mumbai -> Google) on a cold cache; cached 30 s. Moves to
   PostgreSQL in phase 10.
6. **Webhook cutovers** (Twilio, Razorpay, Meta, SES) can lose events if done wrong; always dual-run and dedupe.
7. **Owner capacity**: running a database is now our job (upgrades, vacuum, disk). Monitoring alerts must reach a
   person.

## 11. Open questions for the owner

1. "Only assigned data" for contacts: keep Firebase behaviour (not limited) or limit contacts too?
   (`RESTRICT_ASSIGNED_CONTACTS`)
2. Off-site backup storage: Backblaze B2, Cloudflare R2, AWS S3 (ap-south-1) or Hostinger's backup add-on? Budget and
   retention (proposed 14 daily / 8 weekly / 12 monthly)?
3. Domain names: `api.<domain>` for the API, and which domain serves the app after Firebase Hosting?
4. Cutover order of sub-accounts and acceptable freeze window (proposed 15 minutes, outside Indian business hours).
5. Is a 30-second delay before a removed role takes effect on the VPS acceptable (vs reading Firestore on every call)?
6. Staging: will the Mac mini be available (it needs a static IP or WireGuard), or a second small VPS?
7. Object storage for media (R2 / B2 / MinIO on the VPS) and whether a CDN (Cloudflare) is in scope.
8. When should the read-only Firebase service account for the VPS be created (Cloud Datastore Viewer + Firebase Auth
   token verification needs no key at all)? The owner creates it; it must never hold write roles.
