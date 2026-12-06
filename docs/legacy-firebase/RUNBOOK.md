> **Legacy (Firebase era).** This is the incident runbook for the Firebase project. The current one is [docs/vps/RECOVERY_RUNBOOK.md](../vps/RECOVERY_RUNBOOK.md).

# Incident runbook

For project `nirantarcrm`. Short on purpose: do the first thing that applies, write down what you did and when.

Conventions: `FB` below means `npx --yes firebase-tools@14.27.0`. Every Cloud Function is a Cloud Run service with
the function's name in lower case (`voiceInbound` -> `voiceinbound`). Webhooks, public endpoints and Firestore
triggers run in us-central1; callables and scheduled jobs in us-east1 / us-west1 (`functions/src/functionRegions.json`).
`gcloud` is not installed on the deploy PC: every step below has a console path, `gcloud` lines are optional.

Statements marked **not verified** were not tested on this project.

## 1. Is it down? Where to look first

1. **Status**: https://nirantarcrm.web.app/status (public; re-checks every minute). It asks
   `https://us-central1-nirantarcrm.cloudfunctions.net/systemHealth`, which answers 200 when a function runs and a
   Firestore read succeeds, 503 otherwise. `curl -s https://us-central1-nirantarcrm.cloudfunctions.net/systemHealth`.
   It does not check Twilio, Stripe or SendGrid.
2. **Alerts** (email to the owner): Cloud Monitoring -> Alerting
   (https://console.cloud.google.com/monitoring/alerting?project=nirantarcrm): "Website is down" (uptime check
   "Website home page", every 5 min on https://nirantarcrm.web.app/), "Backend returning server errors" (> 25 5xx in
   10 min across Cloud Run), "Backend error logs spiking" (> 150 ERROR log lines in 10 min).
3. **Error Reporting**: https://console.cloud.google.com/errors?project=nirantarcrm. Browser errors are grouped under
   the service `web-client` (version = web build id); function errors that log a stack trace appear under their
   function's service.
4. **Logs**: Logs Explorer, https://console.cloud.google.com/logs/query?project=nirantarcrm. Useful queries:

   | What | Query |
   |---|---|
   | All function errors | `resource.type="cloud_run_revision" severity>=ERROR` |
   | One function | `resource.type="cloud_run_revision" resource.labels.service_name="voiceinbound"` |
   | Requests that failed | `resource.type="cloud_run_revision" httpRequest.status>=500` |
   | Instances refused (max instances reached) | `resource.type="cloud_run_revision" textPayload:"no available instance"` |
   | Twilio webhooks refused (signature / unknown account) | `textPayload:"TwilioSignature" OR textPayload:"REJECTED" OR textPayload:"Invalid Twilio signature"` |
   | Stripe webhooks | `textPayload:"paymentsStripeWebhook" OR textPayload:"stripeWebhook"` |
   | Stripe silently off (mock billing) | `textPayload:"Stripe is not configured"` |
   | SendGrid webhooks | `textPayload:"sendgridEvents" OR textPayload:"emailInbound"` |
   | Email received by AWS SES | `textPayload:"[sesInbound]"` |
   | Health check failures | `textPayload:"[healthz]"` |

   From the terminal: `FB functions:log --only voiceInbound -n 100 --project nirantarcrm`.
5. **Did something just change?** The last deploy logs are in `.deploy-logs/nirantarcrm/` on the machine that
   deployed; Hosting -> Release history shows web releases. A problem that starts right after a deploy: roll back
   first (section 2 / 3), investigate after.
6. **Provider status**: https://status.twilio.com, https://status.stripe.com, https://status.sendgrid.com,
   https://status.firebase.google.com.

## 2. Roll back the web app (Hosting)

Console: Hosting -> site `nirantarcrm` -> Release history -> the last good release -> menu -> **Roll back**. Takes
effect in about a minute. It does not touch functions or rules.

Without the console: deploy the web app of the last good commit from a separate checkout:

```bash
git worktree add ../nirantar-rollback <good-commit>
cd ../nirantar-rollback && npm ci && npm --prefix functions ci
bash scripts/deploy.sh nirantarcrm hosting
```

If the release also changed functions or rules that the old web app cannot work with, roll those back too (section 3)
or roll forward with a fix instead.

## 3. A broken function

**Redeploy the last good code of that function** (normal fix, a few minutes per function):

```bash
git worktree add ../nirantar-rollback <good-commit>        # skip if it already exists
cp functions/.env* ../nirantar-rollback/functions/          # REQUIRED: env lives only on this machine (git-ignored)
cd ../nirantar-rollback && npm --prefix functions ci
bash scripts/deploy.sh nirantarcrm functions --functions voiceInbound,voiceOutbound
```

Deploying without `functions/.env.nirantarcrm` would deploy the function without its settings (Stripe keys,
`APP_BASE_URL`, ...). The deploy lock is per checkout, so a deploy running from the main checkout does not stop this
one: make sure nothing else is deploying.

**Send traffic back to the previous revision** (fastest, no build; **not verified** on this project): Cloud Run
(https://console.cloud.google.com/run?project=nirantarcrm) -> the service -> Revisions -> Manage traffic -> 100 % to
the previous revision. `gcloud run services update-traffic voiceinbound --to-revisions=<revision>=100 --region=us-central1 --project=nirantarcrm`.
The next deploy of that function puts traffic on the new revision again.

**Stop a function completely:**

- Scheduled job (e.g. `bulkActionScheduler`, `campaignScheduler`, `billingTick`): Cloud Scheduler
  (https://console.cloud.google.com/cloudscheduler?project=nirantarcrm), pick the job named after the function
  (`firebase-schedule-<function>-<region>`) -> Pause. Resume the same way.
- Any function: `FB functions:delete <name> --region <region> --project nirantarcrm --force`. Bring it back with
  `bash scripts/deploy.sh nirantarcrm functions --functions <name>`: an HTTP function gets the same URL back and
  `functions/index.js` re-applies public access on deploy. Firestore-trigger events that happen while the trigger is
  deleted are not delivered later.
- Inside the app: Platform Settings -> **Maintenance mode** signs everyone but platform admins out of the app and
  blocks browser writes (`firestore.rules`); webhooks and scheduled jobs keep running. Bulk sends: the sub-account's
  Contacts -> Bulk actions -> Pause / Cancel (`controlBulkAction`).

`smsInbound`, `voiceInbound`, `voiceOutbound` and the other Twilio webhooks have no fallback: while they are gone or
failing, calls fail and inbound texts are not recorded (Twilio shows error 11200 in its Debugger). The app does not
set a Twilio fallback URL on numbers.

## 4. Restore Firestore data

What exists (set up on the project in November 2026): **point-in-time recovery** (any minute in the last 7 days),
**delete protection** on `(default)`, **scheduled backups**: daily kept 7 days, weekly (Sunday) kept 14 weeks.

Both restore paths create a **new database**; nothing overwrites `(default)`, and the app (web and functions) only
reads `(default)`. Getting data back is therefore two steps: restore into a new database, then copy what you need
back.

**A. Point in time (last 7 days)**: clone the database as it was at a minute (UTC):

```bash
FB firestore:databases:clone "projects/nirantarcrm/databases/(default)" "projects/nirantarcrm/databases/restore-20261120" --snapshot-time 2026-11-20T09:00:00Z --project nirantarcrm
```

**B. From a backup** (older than 7 days, or PITR not usable):

```bash
FB firestore:backups:list --project nirantarcrm
FB firestore:databases:restore --database restore-20261120 --backup projects/nirantarcrm/locations/<location>/backups/<id> --project nirantarcrm
```

**Copy back into `(default)`**:
- A few documents or one tenant: a small Admin SDK script that reads from the restored database
  (`new Firestore({ projectId: "nirantarcrm", databaseId: "restore-20261120" })`) and writes the documents to
  `(default)`. It needs Google credentials with Firestore access where it runs (Application Default Credentials, or
  a service-account key kept outside the repo).
- Whole collections: `gcloud firestore export gs://<bucket>/restore --database=restore-20261120 --collection-ids=...`
  then `gcloud firestore import gs://<bucket>/restore --database="(default)"`. Import overwrites documents with the
  same id and leaves newer documents alone; it does not delete anything.

Limits and traps:
- Writes into `(default)` fire the Firestore triggers: restored contacts, deals or appointments can start "created" /
  "changed" workflows that send texts and emails. Pause the affected workflows first, or restore in maintenance mode
  and check. Whether a managed `gcloud firestore import` fires triggers: **not verified**.
- PITR covers 7 days only; a backup is the state at backup time (daily / weekly). Large restores take time and the
  restored database is billed until you delete it: `FB firestore:databases:delete restore-20261120 --project nirantarcrm`.
- Reading an old version straight from `(default)` with a read-only transaction at a `readTime` inside the PITR window
  (no restore needed) is possible with the Admin SDK: **not verified** here.
- Not in Firestore backups: uploaded files (Cloud Storage), Firebase Auth users, secrets and `functions/.env*`.
  Export Auth users now and then: `FB auth:export auth-users.json --project nirantarcrm` (contains password hashes:
  keep it private). Re-import with `FB auth:import` and the hash parameters from Authentication -> Users -> menu ->
  Password hash parameters.

## 5. Twilio, Stripe or SendGrid down, or a webhook failing

### Twilio (calls, SMS, WhatsApp)

See failures: Twilio Console -> Monitor -> Logs -> Errors (11200 = our endpoint failed or timed out, 11205 = could not
connect); our side: the Twilio query in section 1.

What the app does (from `voiceWebhooks.js`, `smsWebhooks.js`, `recordings.js`, `lib/twilioSignature.js`):
- Every voice/SMS webhook checks Twilio's signature with the sub-account's stored Auth Token against our own hosts
  only; failure = 403, logged. After a custom domain is used in a Twilio URL, that host must be in
  `TWILIO_WEBHOOK_HOSTS`, or every request is refused.
- Inbound SMS is stored once per `MessageSid` (Twilio retries are ignored); if the save fails it is logged and Twilio
  still gets 200, so that message is not retried. Calls are logged once per `CallSid`. Recording callbacks are
  idempotent per Twilio idempotency token and answer 500 on a failed save.
- Outbound texts: a Twilio error is shown to the user; nothing retries a manual send. Workflow SMS/email steps retry
  rate limits, 5xx and timeouts after 1, 5, 15 and 60 minutes (5 attempts). Bulk sends mark failed rows; rows cut off
  mid-send are marked failed and not retried (to avoid duplicates).
- Twilio down: calls and texts fail; there is no second provider. Tell customers; nothing to clean up afterwards
  except re-sending what failed (bulk actions and workflow runs show failed rows / steps with a Retry).
- A sub-account's Auth Token was changed at Twilio but not in Settings -> Phone Integration: all its webhooks answer
  403 (calls fail). Update it there.

### Stripe

See failures: Stripe Dashboard -> Developers -> Webhooks -> endpoint -> event deliveries (Resend from there); our side:
the Stripe queries in section 1.

- `paymentsStripeWebhook` (sub-account payments, Connect): signature checked with `STRIPE_WEBHOOK_SECRET` (503 if not
  configured, 400 if the signature is wrong). Each event id is recorded first (`PayWebhookEvent`); a repeat is a
  no-op, and a failed handling removes the record and answers 500 so Stripe's retry is processed. Resending is safe.
- `stripeWebhook` (agency subscriptions): HMAC check with `BILLING_WEBHOOK_SECRET`, 5-minute tolerance (503 without
  the secret). Events are recorded in `BillingWebhookEvent`; an already processed id is a no-op, a failure is marked
  `failed` and answered 400 so Stripe retries. Resending is safe.
- While Stripe is down: checkout and Connect fail for customers; payments that complete are applied when Stripe
  delivers the webhooks later (Stripe retries for days), and the Checkout return page also confirms a payment.

### SendGrid

See failures: SendGrid -> Activity Feed (sends), Settings -> Mail Settings -> Event Webhook; our side: the SendGrid
query in section 1.

- Sending uses each sub-account's (or agency's) SendGrid key, or the user's connected Gmail/Outlook. A failure is shown
  to the user; workflow emails retry as above. One-time credential emails (invites, password resets) fall back to
  Firebase Auth's own email when the platform SendGrid send fails (`lib/credentialMail.js`).
- `sendgridEvents`: refuses unsigned events (403) unless `SENDGRID_WEBHOOK_PUBLIC_KEY` is set; each `sg_event_id` is
  stored once, so SendGrid's retries are no-ops.
- `emailInbound` (replies into Conversations): 200 and ignored when `INBOUND_EMAIL_DOMAIN` is not set, 403 on a wrong
  `?key=`, 429 when throttled and 500 on errors (SendGrid retries those); stored once per Message-ID.
- `sesInbound` (the same through AWS SES + SNS): logs one word per message (`stored`, `duplicate`, `spam`, `virus`,
  `no_route`, `unknown_route`, `contact_gone`, `not_our_domain`, ...). 403 = not the platform's topic or not signed by SNS;
  429 / 503 are retried by SNS. "Reading the received message from S3 failed (HTTP 403)": the platform's AWS keys may not
  read the inbound bucket. The raw messages stay in that bucket until its lifecycle rule removes them.

## 6. Rotate a leaked secret

Rotate at the provider first, put the new value in place, redeploy, then revoke the old one.

| Secret | Where it lives | After changing it |
|---|---|---|
| `MAILBOX_TOKEN_ENCRYPTION_KEY`, `GOOGLE_OAUTH_CLIENT_ID`, `GOOGLE_OAUTH_CLIENT_SECRET`, `MICROSOFT_OAUTH_CLIENT_SECRET` | Secret Manager (`defineSecret` in `mailbox.js`) | `FB functions:secrets:set NAME --project nirantarcrm`, then `bash scripts/deploy.sh nirantarcrm --with-secret NAME` (about 50 functions bind them; a deploy pins the version), then `FB functions:secrets:destroy NAME@<old version> --project nirantarcrm` |
| `STRIPE_SECRET_KEY`, `STRIPE_WEBHOOK_SECRET`, `STRIPE_CONNECT_CLIENT_ID`, `BILLING_WEBHOOK_SECRET`, `SENDGRID_API_KEY`, `INBOUND_EMAIL_WEBHOOK_KEY`, `ANTHROPIC_API_KEY`, `TWILIO_ACCOUNT_SID` / `TWILIO_AUTH_TOKEN` / `TWILIO_VERIFY_SERVICE_SID` (OTP), `APPOINTMENT_LINK_SECRET`, `SITES_IP_SALT`, `CHAT_IP_SALT`, `MICROSOFT_OAUTH_CLIENT_ID` | `functions/.env.nirantarcrm` on the deploying machine | edit the file, then deploy all functions (`bash scripts/deploy.sh nirantarcrm functions`, about 2 hours in batches) |
| A sub-account's Twilio Auth Token / API key, its SendGrid key | Firestore (server-only collections), entered in Settings -> Phone Integration / Email | rotate at the provider and save the new value in Settings at once (webhooks fail with 403 until the Auth Token matches) |
| Meta app secret | Firestore `PlatformSecret/meta`, Platform Settings | new secret in Meta, save it in the app |
| Public API key of an agency (`nnt_live_...`) | Settings -> API Keys (stored hashed) | revoke it there and create a new one |
| Service account key | none in the repo (`service-account*.json` is git-ignored) | IAM -> Service accounts -> Keys -> delete |

Special cases (from the code):
- `MAILBOX_TOKEN_ENCRYPTION_KEY` encrypts the stored Gmail / Outlook / Google Calendar tokens and there is no second
  key: after rotating it every mailbox and calendar connection has to be reconnected by its user.
- `APPOINTMENT_LINK_SECRET`: existing appointment manage links stop working.
- The Firebase web API key in `src/lib/firebase.js` is public by design; restrict it (APIs & Services ->
  Credentials) rather than rotating it.

## 7. Lock out a compromised user or tenant

**One person** (what the app uses: `Users.status`):
- Platform admin: `/platform/users` -> Suspend. Agency owner: Settings -> Team -> the member -> Suspend
  (`setUserStatus`, status `suspended`). Only in one sub-account: My Staff -> Disable.
- Effect: every callable checks `status == "active"` on each call (`requireActiveUser`) and `firestore.rules` does the
  same, so data access stops at once; sign-in does not reactivate a suspended person.
- It does **not** disable the Firebase Auth account or revoke sessions, and a browser-calling token already issued
  stays valid for up to 1 hour (`getTwilioVoiceToken`, ttl 3600; `voiceOutbound` does not check the person's status).
  For a real compromise also: Firebase console -> Authentication -> Users -> the user -> Disable account; and, if
  they may place calls, delete the Twilio API key (SK...) of the affected sub-account in the Twilio console and create
  a new one in Settings -> Phone Integration ("Regenerate WebRTC Keys").

**A sub-account**: Sub-accounts -> the account -> Pause (`subAccountLifecycle`, `lifecycle_status: "paused"`). A
trigger writes `TenantLock/<id>`; `firestore.rules` then lock its users out. The agency owner keeps access.

**A whole agency**: platform admin -> `/platform/agencies` -> Suspend (`updateAgency`, status `suspended`, platform
admins only). `TenantLock` markers lock everyone in the agency out in `firestore.rules`, the agency owner included;
sending (SMS, email, new call tokens) stops through the billing check (cached up to 30 s per instance); the public API
answers `agency_suspended`. Inbound webhooks (texts, calls to its numbers) are still processed. That every callable
refuses a suspended agency: **not verified** (the rules do; not every callable checks).

**Everyone**: Platform Settings -> Maintenance mode (section 3).

## 8. After the incident

- [ ] Write down: start, detection, what users saw, what was done (with times), end.
- [ ] Undo temporary measures: maintenance mode, paused scheduler jobs, traffic pinned to an old revision, suspended
      accounts that were cleared.
- [ ] If data was restored: delete the `restore-*` database; check workflows did not send anything unexpected.
- [ ] If a secret leaked: old versions destroyed / revoked at the provider; check the provider's logs for use.
- [ ] Redeploy from `main` so production matches the repository again (`bash scripts/deploy.sh nirantarcrm --dry-run`
      first).
- [ ] Re-send what failed (bulk actions, workflow steps with Retry, Stripe / SendGrid deliveries).
- [ ] Add the alert or check that would have caught it sooner; update this runbook.
- [ ] Tell affected customers what happened and what they need to do.
