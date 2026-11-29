# Cutover runbook: one sub-account from Firebase to the VPS

Order (DECISIONS.md #4): "Testing" (`nRfdfjqM3WvMGV0DmONY`) first, then small sub-accounts, FranNest
(`QbJGv6Nt5zXrHbSt4phT`) last. Freeze window: 15 minutes, outside Indian business hours.
Tooling: `deploy/vps/cutover.sh <staging|production> <step> <sub-account> [...]` from Git Bash on the owner's PC.
Hard rules: nothing writes to Firebase (Firestore is only READ by the exporter); Twilio numbers are repointed by the
owner by hand; production steps need `--allow-production` and are the owner's.

## How the switch works (one list, no rebuild)

- `backend_config` (migration `990_ops.sql`, one row `default`): `pg_accounts` = sub-accounts whose **every module**
  runs on PostgreSQL (`*` = all), `frozen_accounts` = sub-accounts in a write freeze, `platform_billing` = agency plans /
  wallets read from PostgreSQL (platform-wide, separate on purpose).
- The API serves it at `GET /api/v1/public/backend-config` (cached 5 s in the API, 15 s in browsers).
- The web app (`src/lib/backendEnv.js`) reads it before the first screen (3 s timeout, then the last answer kept in the
  browser, then the build-time `VITE_PG_ACCOUNTS`), re-reads it every minute and **reloads the page** when a sub-account
  changed backend. Every module model (contacts, conversations, opportunities, workflows, calendars, marketing, sites,
  memberships, payments, documents, reputation, live chat, AI agents, WhatsApp Cloud, Meta channels, Social Planner)
  derives its flag from that one list
  (`src/lib/backendFlagsModel.js`, tested in `tests/backend-flags.test.js`), so a sub-account is never half-moved.
  The old per-module `VITE_*_BACKEND` / `VITE_*_PG_ACCOUNTS` build flags are ignored. Platform-wide switches stay
  separate: tenancy (`VITE_TENANCY_BACKEND`) and platform billing (`platform_billing`).
- **Freeze** = the sub-account in `frozen_accounts`: the app covers `/account/<id>/...` with "This sub-account is
  moving to new servers" (nobody can change anything in the browser, so nothing is written to Firestore from the app),
  and the VPS API refuses every non-GET request for it with 423. Server-side Firebase writers (Twilio webhooks,
  scheduled functions, Firebase workflows) are not stopped by this: that is why the numbers are repointed inside the
  window, before the final export.

## Before the day

1. Staging dry run of the whole flow for the sub-account (`cutover.sh staging dryrun <id>`, below). Fix any verify
   difference first.
2. Production release of the current `main` (owner): migration 990 applied, `GET /api/v1/public/backend-config` answers.
   Web build with `VITE_CRM_API_URL=https://<site>/api` (production web already has it).
3. Tenancy fresh in production PostgreSQL (`to-vps.sh` equivalent for production, owner decision): users, roles,
   sub-account documents (ROADMAP_STATUS.md phase 10 "keeping Postgres in step").
4. Twilio: list of the sub-account's numbers (`assigned_numbers`, default, WhatsApp) and whether its TwiML App is
   shared (then create a new one first, CONVERSATIONS.md section 5).
5. Announce the window to the sub-account's users.

## The window (target <= 15 min)

| # | Step | Command / action | Who |
| --- | --- | --- | --- |
| 1 | Freeze | `cutover.sh production freeze <id> --allow-production` (waits 70 s so every open browser shows the notice) | owner |
| 2 | Cancel Firebase scheduled messages of the sub-account (otherwise both sides send them) | Firebase app, before step 1 if possible | owner |
| 3 | Repoint Twilio numbers to the VPS | `cutover.sh production repoint <id> --allow-production` (`--dry-run` first; docs/vps/PHONE_SYSTEM.md), or the checklist below by hand | owner |
| 4 | Export (READ-ONLY) | `cutover.sh production export <id> --allow-production` (full per-sub-account export; `--since <first export start>` for a delta) | owner |
| 5 | Load + verify | production load of that folder for the sub-account (separate owner decision: the production database holds no customer data yet; staging uses `to-vps.sh <dir> --sub-account <id>`) | owner |
| 6 | Flip | `cutover.sh production flip <id> --allow-production` | owner |
| 7 | Unfreeze | `cutover.sh production unfreeze <id> --allow-production` | owner |
| 8 | Smoke test | open the sub-account (contacts, inbox, a board, a workflow), send a test text and call both ways, `GET /api/v1/admin/status` has no problems | owner |

Every step is timed in `cutover_log` (`cutover.sh <env> status <id>`).

### Twilio repoint checklist (owner, per number of THAT sub-account only)

- Messaging "A message comes in": `https://srv2214325.hstgr.cloud/webhooks/sms-inbound` (POST).
- Messaging status callback: `https://srv2214325.hstgr.cloud/webhooks/sms-status`.
- Voice "A call comes in": `https://srv2214325.hstgr.cloud/webhooks/voice-inbound` (POST).
- TwiML App (browser dialer) Voice URL: `https://srv2214325.hstgr.cloud/webhooks/voice-outbound` — only when the App is
  not shared with other sub-accounts, else a new App whose `AP...` sid is stored in the sub-account's credentials.
- Then `UPDATE phone_number_assignments SET webhook_target = 'vps' WHERE sub_account_id = '<id>'` (informational).
- WhatsApp Cloud / Messenger / Instagram: the shared Meta app webhook is moved once for all (`/api/hooks/meta`,
  `/api/hooks/whatsapp`, see the meta module docs); messages of sub-accounts still on Firebase must keep reaching
  Firebase until then, so do that move only with the owner's plan for the Meta app.
- Numbers of other sub-accounts keep their Firebase URLs. Signature failures answer 403 and appear in Twilio's debugger.

## Rollback (any time)

1. `cutover.sh production rollback <id> --allow-production` (removes the sub-account from `pg_accounts` and
   `frozen_accounts`; browsers reload onto Firebase within a minute).
2. `cutover.sh production rollback-twilio <id> --allow-production` (`--dry-run` first) points the numbers and the
   TwiML App back to the addresses `functions/src/lib/twilioWebhooks.js numberWebhooks()` sets (only fields that are
   ours; another system's address is left alone). By hand in the Twilio console works too.
3. Data written on the VPS meanwhile stays in PostgreSQL; copying it back to Firestore is a deliberate owner step
   (shapes match; no reverse script is run automatically, and this project never writes Firebase).

## Monitoring during and after

- `deploy/vps/health.sh` (every 5 min): disk, memory, Postgres, containers, HTTPS, certificate, backups, plus outbox lag
  (> 300 s), due jobs (> 900 s), late workflow runs (> 300 s) and the worker heartbeat (> 120 s); CRIT e-mails
  `ALERT_EMAIL` through SES (same problem set at most once an hour, a new problem at once, one "recovered" mail).
- `GET /api/v1/admin/status` (platform admins): queues, lag, heartbeat, recent server errors with request ids, pool, DB.
- Logs: JSON lines with `reqId` (= `X-Request-Id`), `docker compose logs api | grep <reqId>`; Docker rotates them
  (daemon.json: json-file 3 x 10 MB), `/var/log/nirantar/*.log` weekly via logrotate.

## Staging dry run: "Testing" (2026-11-29)

`deploy/vps/cutover.sh staging dryrun nRfdfjqM3WvMGV0DmONY` (export READ-ONLY from Firestore, load into
`nirantar_staging`), third run, all steps ok:

| Step | Seconds | Notes |
| --- | --- | --- |
| freeze | 1 | `frozen_accounts` = Testing; a write through the API answered 423, a read 200 (checked separately) |
| export | 32 | 97 top-level collections queried with `sub_account_id ==` + tenancy whole: 1,480 documents, 1.4 MB |
| load + verify + vacuum | 85 | loader `--sub-account`; verify: 61 / 61 contacts, 286 / 286 activities, conversations, Twilio credentials, workflows, pipelines, deals all equal, 200-activity sample identical, search spot checks 167 / 167; ~23 s of that is the search check |
| flip | 2 | `pg_accounts` = Testing; `/staging/api/v1/public/backend-config` showed it at once |
| unfreeze | 2 | |
| **freeze -> unfreeze** | **139** | without the 70 s settle wait the real freeze step adds (dry run skips it) |
| unflip | 1 | dry run only: staging back to all-Firestore |

A delta export (`--since` one day back) read the same 97 collections in 33 s and wrote 11 changed documents
(+ `Contact.ids` 61, `Activity.ids` 286 for the deletion check).

Problems found by the dry runs and fixed: verify compared a per-sub-account export with the whole database
(`to-vps.sh` now passes `--sub-account` to verify); the API contact document lacked `updated_by_source`, which
Firebase writes since 2026-11-25 (added to `contactDoc`).

**FranNest estimate**: the full export of 2026-11-29 read Contact at ~200 documents/s and Activity at ~310/s with the
default limiter (400/s). FranNest has ~160k contacts + ~160k activities + audit / runs, so a per-sub-account export
is ~15-25 min even at `MAX_DOCS_PER_SEC=1500` (Firestore cannot filter on `updateTime`, so a delta reads every
document of the sub-account too). Plan for FranNest: full per-sub-account export + load + verify the day before
(no freeze); in the window export only the collections that change during the day (`--collections
SubAccount,Users,Agency,TenantLock,Contact,Activity,ConversationState,SmsInboundSeen,Deal,Appointment,AutomationRun,ScheduledMessage,CampaignRecipient
--since <the day-before export start>`) and run a staging FranNest dry run first to time it.
