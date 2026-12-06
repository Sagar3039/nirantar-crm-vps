# Database safety and tenant isolation

Master plan tasks 1.6 (database safety), 1.7 (tenant isolation) and 0.6 (texts stuck at "sent").
Branch `db-safety`. Nothing here changes production until it is released; RLS stays off after a release
until it is switched on by hand (see "Row-level security").

| Piece | Where | Test |
|---|---|---|
| Cross-tenant tests over every route | `server/test/cross-tenant.test.js`, `server/test/helpers/crossTenant.js`, `server/test/helpers/routeAllowlist.js` | itself |
| Timeouts | `server/src/db/poolOptions.js`, `deploy/vps/postgres/roles.sh` | `server/test/db-safety.test.js` |
| Runtime role facts | `server/src/db/safety.js` (GET /v1/admin/status `dbSafety`), `deploy/vps/postgres/check-db-safety.sql` | `server/test/db-safety.test.js` |
| Per-tenant fairness | `server/src/jobs/runner.js`, `server/src/repo/jobs.js` (caps), `server/src/email/dispatcher.js` (round robin), `migrations/999zx_db_safety_fairness.sql` | `server/test/fairness.test.js` |
| Row-level security phase 1 | `migrations/999zy_rls_phase1.sql`, `server/src/db/rls.js`, `server/src/db/tx.js` | `server/test/rls.test.js` |
| Stuck "sent" SMS re-check | `server/src/conversations/statusRecheck.js` | `server/test/sms-status-recheck.test.js` |

## Cross-tenant tests

`server/test/cross-tenant.test.js` builds the real API (`buildApp`) on a fresh database with:

- two agencies (AGA, AGB), each with two sub-accounts, and in each agency a user of every role: agency owner,
  sub-account admin, staff, viewer (plus a platform admin, so `bootstrapFirstAdmin` cannot promote anyone);
- one row of each tenant in **every** table that has a `sub_account_id` or `agency_id` column (about 155 tables:
  contacts, conversations, messages, opportunities, files, jobs, workflows, calendars, ...). The rows are built from
  the schema (`seedTenantRows`), all with the same record id per tenant, text columns holding the tenant's marker
  (tenant B: `LEAKB`), plus a real SMS in a conversation;
- a trigger on every table that logs each write to a row of tenant B, and each row of anyone else that now points at
  B's record id (`installWatch`).

Sweeps (each fails with the list of offending routes):

1. **records sweep**: A's agency owner calls every non-public route on A's own sub-account / agency with B's record
   id in every path parameter, the usual id fields of the body (`contactId`, `ids`, `dealId`, `fileId`, ...) and of
   the query string. No answer may contain B's marker, no row of B may be written, no row of A may now reference B's
   record (`LINKS_OK` lists the four reviewed exceptions: per-person conversation read / star markers and calendar
   schedules keyed by an arbitrary id, all inside the caller's own sub-account).
2. **foreign sweep**: every role of A calls every route with B's sub-account / agency; staff, viewer and the
   sub-account admin of A's first sub-account also call it on A's second sub-account, which they are not assigned
   to. Every `/v1` route must answer 403 / 404 (the routes in `SELF` that are scoped to the caller only must not leak
   or write; the ones that take a sub-account and call `guard()` on it must still refuse). `OWN_AGENCY` lists five
   reviewed routes that ignore the agency named in the request and answer for the caller's own agency.
3. **callable actions sweep**: the action names the server dispatches on are read from the source (`case "x":`,
   `action === "x"`); every callable that dispatches on an action is called with each of them (23 callables, about
   9,100 calls).
4. **targeted writes**: the core records with bodies that pass the input checks (merge, notes, tags, bulk tags,
   companies / opportunity links, stage moves, activities, message read flags, send / schedule SMS, media zip, bulk
   jobs of every kind), then the job runner works the queued jobs: B unchanged, A's export holds nothing of B.
5. **public REST API**: A's API key with A's sub-account and B's ids, and with B's sub-account.
6. **private files**: every role of A on B's private file paths, and `POST /v1/files/sign` for them.
7. B's rows are byte-for-byte what was seeded after everything.

A sanity test proves the sweeps reach the handlers: the same calls with A's own ids return A's data.

**New routes are covered automatically**: the sweeps walk `app.routeList`; a route is skipped only when it is in
`PUBLIC` (`server/test/helpers/routeAllowlist.js`, shared with `routes-authz.test.js`, each entry with the reason it
is safe). The allowlists must name existing routes.

Results on this branch: no cross-tenant read or write found (the API scopes every query by the sub-account checked
in `guard()`). Findings that are by design and documented, not fixed:

- `accounts/<id>/media/**` files are "link" kind (`server/src/files/store.js`): anyone holding the random file URL
  can fetch it, as with Firebase download tokens, so `POST /v1/files/sign` signs such a path for anyone. Private
  prefixes are refused.
- Bulk job ids are stored as typed (`job_items`) and the job's total counts them; the runner only reads them inside
  the job's own sub-account, so a foreign id is skipped as "not found".

Not covered: action-specific body fields of callables beyond the common id fields; routes that need a real external
service to get past input checks (Twilio purchase, OAuth callbacks). About 100 routes answer 400 to the generic
body; the core ones among them are covered by the targeted block.

Security pass 2026-12-06 (branch `security/tenant-gaps`):
- Every tenant table is now seeded (the test fails if one is not): `calendar_preferences` (CHECK id = sub_account_id)
  and the sealed-secret tables `email_sender_settings` / `lead_ads_pages` (`*_enc` columns get `v1.<marker>`).
- The targeted block got the record routes that took an id but never passed the generic body (notes, quick notes,
  trigger links, URL redirects, stage history, task batch, calendar availability, appointments create / edit, workflow
  owner, contact create with a company, contact query rows, bulk opportunity / workflow / recycle-bin jobs), and three
  existing entries whose bodies had stopped passing the input checks (SMS send, scheduled message, set_field job) were
  fixed. A targeted call answering 400 now fails the test unless the answer is the refusal of B's id ("... is not in
  this sub-account", "not found"), so a body that drifts out of date can no longer make a check vacuous.
- Found and fixed: `POST / PATCH /accounts/:id/appointments` stored another sub-account's `contact_id` /
  `booking_calendar_id` (a dangling link only: every read re-scopes by sub-account, nothing was read or sent). Both
  now answer 400 "That contact / calendar is not in this sub-account."
- Still not reached: recordings by Twilio sid (needs a sid-shaped id), uploads (multipart), provider credential checks
  and the create routes that name no other record.

## Timeouts

| Connection | statement_timeout | idle_in_transaction_session_timeout | Why |
|---|---|---|---|
| API (`poolOptions("api")`) | 30 s | 60 s | a request never waits longer; unchanged from before |
| worker (`poolOptions("worker")`) | 60 s | 5 min | job chunks are batched (imports 250 rows, exports 1,000, bulk SMS 10) so each statement is short; a chunk's transaction may wait on DNS / provider calls (e-mail verification: 50 MX lookups) |
| ops scripts (`poolOptions("script")`: lastActivityBackfill, contactDataFix) | 2 min | 5 min | batches of a few thousand rows |
| role `nirantar_api` (and `nirantar_staging_api`) default | 60 s (already set) | 2 min (new, `roles.sh`) | everything else that connects as the runtime role |
| server (`postgresql.conf`) | 0 | 5 min | owner role / migrations: unchanged |

The pools send their values as connection start-up parameters, so they hold whatever the role says;
`DB_STATEMENT_TIMEOUT_MS` / `DB_IDLE_TX_TIMEOUT_MS` override them per process (0 = off). The role defaults are
applied by `deploy/vps/postgres/roles.sh`, which `rollout.sh` runs after every migration (a migration cannot: the
owner role has no CREATEROLE).

Production, read-only check on 2026-12-05 (`check-db-safety.sql`): `nirantar_api` is not superuser, has no
BYPASSRLS, has `statement_timeout=60s`, connection limit 60; **all 192 tables, 549 indexes and 9 sequences are owned
by `nirantar`** (the owner role), the runtime role owns nothing. `idle_in_transaction_session_timeout` is 5 min
server-wide; the role-level 2 min arrives with the next `roles.sh` run.

## Per-tenant fairness

Job runner (`server/src/jobs/runner.js`; imports, exports, bulk SMS / WhatsApp, tag / delete / field jobs):

- **time slices**: a job hands its lease back after 5 s of chunks and goes back in line (the cursor keeps its place);
  a 166k-row import no longer holds the runner until it is done;
- **round robin**: the next job comes from the sub-account served least recently (`jobs.last_slice_at`, stamped on
  every chunk), then the job served least recently, then the oldest;
- **concurrency caps**: at most 1 leased job per sub-account and 2 per agency at the same time, across runners (the
  claim takes an advisory lock so the counts hold);
- **slots**: the worker runs 2 jobs at once (`JOB_RUNNER_SLOTS`), necessarily of different sub-accounts.

Caps on unfinished jobs (`assertJobQuota`, at creation; 429 `resource-exhausted` with a plain message):

| Class | Types | per sub-account | per agency |
|---|---|---|---|
| imports | `*_import` (contacts, companies, opportunities, members) | 3 | 10 |
| exports | `*_export` | 3 | 10 |
| bulk sends | `send_sms`, `send_whatsapp`, `send_email` | 5 | 20 |

Override with `JOB_QUOTA_<CLASS>_ACCOUNT` / `_AGENCY` (e.g. `JOB_QUOTA_IMPORT_ACCOUNT=5`). Existing per-sub-account
send rates stay as they were: bulk SMS 45 / minute per sub-account and 60 / minute per number.

Email dispatcher (`server/src/email/dispatcher.js`): each claim splits its batch evenly between the sub-accounts
with due rows, the one served least recently first (before: oldest `send_after` first, so one large campaign held
everyone else back until it was through).

## Row-level security

Phase 1 delivers the design, the policies, the switch and the session variable, tested; it is **off** in production.

- `migrations/999zy_rls_phase1.sql` creates `crm_rls_allows(sub_account_id)` and a policy `crm_tenant_isolation`
  (USING and WITH CHECK) on `contacts`, `conversations`, `activities` (messages) and `deals` (opportunities). It does
  not enable RLS.
- Rule, when enabled: `app.sub_account_id` set -> only that sub-account's rows; `app.rls_system = 'on'` -> all rows
  (cross-tenant system work); neither -> all rows while `crm.rls_strict` is not `on`, none once it is.
- The API: `guard()` puts the checked sub-account on `ctx.actor` (a symbol key: kept by spreads, never written to
  `crm.actor` / audit rows); `withTx` runs `SET LOCAL app.sub_account_id` from it when `RLS_SESSION=on`.
- Switch (owner role, DDL): `docker compose -p nirantar run --rm migrate node src/db/rls.js status|enable|disable`,
  `... rls.js strict on|off`.
- `server/test/rls.test.js` (as a non-superuser role like `nirantar_api`): off changes nothing; on + A's session
  reads none of B's rows even with no sub-account filter, by id or by scan, cannot update / delete them, cannot insert
  or move rows into B; strict + unset sees nothing; the API keeps answering A's requests with RLS on.

Rollout plan:

1. Release (policies created, RLS off). Nothing changes.
2. Staging: set `RLS_SESSION=on` in staging-api.env, `rls.js enable` on `nirantar_staging`. Run the page suites and
   the load test. Check plans of the heavy reads (contact search, filters, inbox) with `EXPLAIN (ANALYZE, BUFFERS)`:
   **with RLS on, operators that are not LEAKPROOF (ILIKE / trigram `%`, jsonb `@>`) can no longer be used as index
   conditions ahead of the policy**, so a contact search on a 166k-contact sub-account may fall back to a scan. This is
   the gate for production; if it shows, the fix is to make the policy cheap to combine (`sub_account_id =
   current_setting(...)` alone, with system paths using a BYPASSRLS role) or to keep those reads on their own
   sub-account-filtered index.
   Measured 2026-12-06 (security round 1, 166k contacts in one sub-account, local PostgreSQL 17): a one-word search
   20.6 ms -> 270.8 ms and a rare-name search 5.2 ms -> 230.7 ms with RLS on (whole-table seq scan). Fix:
   `deploy/vps/postgres/rls-leakproof.sql` (`ALTER FUNCTION pg_catalog.textlike(text, text) LEAKPROOF`; only the LIKE
   pattern can make it raise an error, never a row), run as superuser by `roles.sh` on both databases after every
   migration. With it: 2.6 ms and 4.8 ms, isolation unchanged (`server/test/rls-leakproof.test.js`).
   Scripted: `deploy/vps/rls-trial.sh` (root, on the VPS, in /opt/nirantar/deploy; needs a staging release that
   contains `server/src/db/rlsTrial.js`). `--dry-run` prints every command; the real run checks staging-migrate is on
   nirantar_staging, the runtime role has no BYPASSRLS and textlike is LEAKPROOF, times the contact search, enables RLS,
   checks isolation both ways as the runtime role (rolled-back UPDATE probe included), times the search again, checks
   staging health and switches RLS off on every exit (`--keep-on` keeps it on after a clean run, for the page suites).
3. Production: `RLS_SESSION=on` first (only sets a variable), then `rls.js enable` at a quiet hour; watch
   `/v1/admin/status` errors and `longestQueryS`. Off again with `rls.js disable` (instant, no data change).
4. Phase 2: every worker / webhook / job path that works across sub-accounts sets `app.rls_system = 'on'` or the
   sub-account it works for (job runner: the job's sub-account; webhooks after they resolved the tenant), plain
   `pool.query` reads of the API move into `withTx` or a read helper that sets the variable; then `rls.js strict on`.
5. More tables (companies, tasks, files, workflows, calendars ...) with the same policy.

## Texts stuck at "sent" (Phase 0.6)

`server/src/conversations/statusRecheck.js`, started by the worker (`startMessagingWorker`):

- every 2 hours: outbound SMS / WhatsApp sent through Twilio (SM / MM sid, not MSG91, not Meta) still "sent" more
  than 2 hours after sending, last 3 days, at most 500 a run;
- nightly (first run after 02:00): the same over the last 30 days, at most 5,000;
- `GET /Messages/{sid}.json` with the sub-account's Twilio credentials (`getCredFor`), one request at a time per
  Twilio account, at most 5 a second; a 429 / 20429 stops that account for the run;
- the answer is applied exactly like `POST /webhooks/sms-status`: status only moves forward, `error_code` (and
  Twilio's `error_message`) stored, bulk counters, 21610 -> SMS opt-out, refund of failed platform-paid messages;
  `data.status_source = "recheck"`;
- each text is asked at most once per 20 hours and 5 times (`data.status_checks`, `status_checked_at`,
  `status_check_twilio`, `status_check_error`); `SMS_STATUS_RECHECK=off` turns it off.

Production, read-only count on 2026-12-05: **1,237** outbound Twilio texts in 5 sub-accounts are "sent" for more
than 2 hours within the last 30 days (the first nightly run asks about all of them); **195** of them are from the last
3 days (the 2-hourly run). How many change depends on Twilio's answers (in the last 7 days, 12,759 texts reached
"delivered" and 1,480 "undelivered" through the webhook).
