# Messaging parity gaps closed on the VPS

Branch `gaps-messaging`. Closes the conversations / billing gaps listed in CONVERSATIONS.md section 6 and BILLING.md
"Parity gaps" that belong to messaging. Migrations `981`-`986`; tests `server/test/messaging-gaps.test.js` (22),
`tests/messaging-api-model.test.js` (4), importer fixtures in `migration/importer/test/importer.test.mjs`.
Wiring: `server/src/conversations/messagingRegister.js` (one line each in `app.js` / `worker.js`).

Nothing here changes a Twilio number, a webhook at Twilio / Meta / MSG91, or sends a real message: every provider is
a fake in tests, and staging keeps `AUTOMATED_SENDS=off` (bulk SMS / WhatsApp refuse to start there).

## 1. Call recordings page (`server/src/recordings/index.js`, `981_recordings_page.sql`)

Port of `functions/src/recordings.js` + `lib/callRecording.js`.

| Route | Firebase | Who |
| --- | --- | --- |
| `GET /v1/accounts/:a/recordings?kind&direction&contact_id&agent_uid&phone&since&until&cursor&limit` | page query on `CallRecording` | canAccessRecordings |
| `GET /v1/accounts/:a/recordings/stats` | count / sum / average aggregates + voicemails | canAccessRecordings |
| `GET /v1/accounts/:a/recordings/:sid` (+ the call's disposition / notes) | deep link + `Activity/call_<sid>` | canAccessRecordings |
| `GET /v1/accounts/:a/recordings/:sid/link[?dl=1]` -> `GET /v1/public/recordings/:sid/audio?...&s=` | `recordingAudio` | signed 5-minute link (HMAC derived from CREDENTIALS_KEY); audited once per person / recording / UTC day / kind |
| `POST /v1/callables/saveRecordingSettings` | same payload | sub-account admins |
| `POST /v1/callables/deleteCallRecording` | same payload; Twilio DELETE first, Twilio 404 = gone; held rows skipped | sub-account admins |
| `POST /v1/callables/setRecordingLegalHold` | same payload; refused while the sub-account is pending deletion | sub-account admins |

`phone_keys` is a generated column (last 10 digits of from / to) with a GIN index. The daily sweep (worker, after 03:30
UTC, advisory lock, state in `messaging_state`) first reconciles recordings pending > 24 h (Twilio completed / absent /
failed; other errors retried until 72 h), then deletes recordings older than `settings.call_recording_retention_days`
(not pending, not held), round-robin with a cursor, 1000 per sub-account per run, audit
`subaccount.recordings_retention_purged`. The existing `/recordings/:sid/audio` proxy now audits plays too. The importer
keeps `legal_hold` and the hold / start / pause / stop fields of `CallRecording` (it dropped them before).
Front end: `src/lib/recordingService.js` uses these routes for sub-accounts on PostgreSQL conversations (list re-read
every 20 s instead of a live listener); the three callables route through `src/lib/callable.js`.

## 2. MSG91 / India DLT (`server/src/sms/`, `982_sms_providers.sql`)

`dlt.cjs` and `msg91.cjs` are vendored unchanged from `functions/src/sms/`. Store / routing / queue / webhook / settings
are re-written on PostgreSQL with the Firebase rules: provider per sub-account (`sms_provider_configs.provider`),
template matching, header checks, the 10:00-21:00 IST promotional window (`sms_queue`, drained every 5 minutes by the
worker; a row left in `sending` is never resent), no Twilio fallback, no media, usage at charge 0 (customer's account).
`deliverSms` asks MSG91 first for non-WhatsApp sends, so person sends, scheduled sends, workflow SMS and bulk SMS all
follow it. Delivery reports: `GET|POST /v1/hooks/msg91?account=<id>&token=<token>` (PUBLIC_API_URL base), token checked
in constant time on SHA-256, statuses only move forward, failed / undelivered refunded, bulk counters updated.
`POST /v1/callables/smsSettings` keeps every Firebase action (status, save_provider, test_connection, disconnect_msg91,
rotate_webhook, save_registry, list/save/delete_template, import_csv). Difference: the auth key and the webhook token
are sealed with CREDENTIALS_KEY (Firebase stored them in clear). As in Firebase, MSG91 replies are not received.

## 3. Bulk SMS / WhatsApp (`server/src/conversations/bulk.js`, `bulkStats.js`, `983_bulk_messaging.sql`)

`POST /v1/accounts/:a/messaging/bulk` (startBulkMessage payload for channels sms / whatsapp), `.../:id/control`
(pause / resume / run_now / cancel), `.../:id/batches`, `.../:id/recipients`. A `jobs` row (`send_sms` / `send_whatsapp`)
run by the job runner: chunks of 10, recipient claimed and committed before the provider call, 45 / minute per
sub-account (`rate_limits` bucket `bulk_sms`), schedule days / hours window, DLT window for promotional MSG91 texts,
drip batches at their slot time (`bulk_action_batches`), empty wallet / paused account pauses the job. The runner got
an optional `{ consumed, deferMs }` answer from a handler (come back later without failing). WhatsApp uses the Meta
template path (vendored `bulkTemplateContent` / `sendBulkTemplate`) when the sub-account chose Meta, else Twilio
WhatsApp. Counters: `stats.sent / failed / skipped / processed / succeeded` from the recipients (recomputed at the end),
`delivered / undelivered` once per recipient from the Twilio status webhook, MSG91 reports and the Meta webhook
(read counts as delivered), `replied` from inbound texts within 7 days (STOP / START excluded). Front end:
`src/lib/bulkMessagingApi.js` routes sms / whatsapp of moved sub-accounts there.

## 4. Merge tags (`server/src/lib/mergeData.js`, `984_trigger_links.sql`, `conversations/triggerLinks.js`)

`{{custom_values.<key>}}` (custom_values), `{{contact.<custom field key>}}` / `{{custom_fields.<id>}}` (custom_field_defs +
contacts.custom_fields), `{{trigger_link.<key>}}` (trigger_links; unknown keys render empty) are now loaded for workflow
steps, campaign / bulk / workflow email, person and bulk SMS / WhatsApp and WhatsApp templates; the renderer is the
vendored `templateRender.cjs` (person SMS used a smaller renderer before). Trigger links: CRUD under
`/v1/accounts/:a/trigger-links` (+ `/clicks`), public `GET /v1/hooks/links/:key?c=<contact>` (302, scanners / HEAD not
counted, unique per contact, contact note, `link_click` outbox row -> "Trigger link clicked" workflows). Importer loads
`TriggerLink`. `TriggerLinksView.jsx` uses the API for moved sub-accounts.

## 5. Email sender identities (`server/src/email/identities.js`, `985_email_identities.sql`)

Callables `createEmailIdentity`, `getEmailIdentityStatus`, `getEmailStatus`, `saveEmailSettings` (payloads of
`functions/src/email.js`, routed for sub-accounts on the VPS email backend). Domain claim -> SES CreateEmailIdentity
(Easy DKIM) -> the page shows 3 CNAMEs, the ownership TXT `_nirantar.<domain>` = `nirantar-verify=<token>` and an
optional DMARC record. Verified = SES VerifiedForSendingStatus AND the TXT token; a domain verified by one workspace
cannot be claimed by another. The worker re-checks unverified domains every 15 minutes for 7 days (Firebase only
checked when the page asked; both happen here). Sending (`email/service.js`): the requested From, else the workspace's
saved From; used as is on a platform domain (EMAIL_FROM_DOMAINS) or a domain the workspace / its agency verified, else
the platform sender with the wanted address as Reply-To; the saved sender name fills an empty name. Only the platform
mode exists on the VPS: "own SES keys" / SendGrid answer 412. Imported EmailDomain rows start unverified (re-checked).

### Owner action: a separate, identity-only IAM permission set (do not reuse or widen the send key)

The VPS send key can only send. Create a NEW IAM user (or role) for the identity calls, e.g. `nirantar-vps-ses-identities`,
with only this policy (region of SES_REGION, default ap-southeast-2; replace the account id):

```json
{
  "Version": "2012-10-17",
  "Statement": [
    {
      "Sid": "NirantarDomainIdentitiesOnly",
      "Effect": "Allow",
      "Action": ["ses:CreateEmailIdentity", "ses:GetEmailIdentity"],
      "Resource": "arn:aws:ses:ap-southeast-2:<AWS_ACCOUNT_ID>:identity/*"
    }
  ]
}
```

Then put its access key in `/etc/nirantar/api.env` AND the worker's env (never in git):
`SES_IDENTITY_ACCESS_KEY_ID=...`, `SES_IDENTITY_SECRET_ACCESS_KEY=...` (or `SES_IDENTITY_ROLE_ARN=...` with the
existing `AWS_WEB_IDENTITY_TOKEN_FILE`). Without them the domain endpoints answer "not set up" and everything goes out
from the platform sender as before. Two more checks on the existing send key / account:
- its policy must allow `ses:SendEmail` (and `ses:SendRawEmail` for attachments) on `identity/*` or on each verified
  workspace domain; if it is scoped to `identity/frannest.com` only, a verified workspace From fails with "not authorized"
  (the send then fails, it is not silently re-sent from the platform sender);
- the SES account is still in the sandbox (production access denied): mail only reaches verified recipients until AWS
  grants production access.

### Email domain verification (2026-12-06): the platform role, already-verified domains, the sending list

Code: `server/src/email/identities.js`, tests `server/test/email-domain-identity.test.js`.

- **Read-only fallback (2026-12-07).** The VPS has no AWS role: role `nirantar-ses-sender` trusts a Google (Cloud Run)
  identity, not this server. So with neither `SES_IDENTITY_*` nor `AWS_ROLE_ARN`, domain status is read with the
  send-only IAM user's keys (read only: never create or delete). That user needs one more action, which the owner adds
  to the `ReadSendingLimits` statement of `nirantar-vps-ses-sender` (policy `ses-send-frannest-only`):
  `"Action": ["ses:GetAccount", "ses:GetSendQuota", "ses:GetEmailIdentity"]`.
  Until it is added, Platform Settings > Email > Sending domain shows "Status unknown" and names the missing permission,
  instead of "Not added". "Check Again" on a sub-account never un-verifies a domain because SES could not be asked.
- **Credentials.** With no `SES_IDENTITY_*` settings, the identity calls use the platform's keyless role
  (`AWS_ROLE_ARN` + `AWS_WEB_IDENTITY_TOKEN_FILE`, the role platform email uses), never the send-only user's keys.
  No new key is needed.
- **Domains already verified in our SES account** (for example sanatanjana.com and inasuitcase.com) need only
  `ses:GetEmailIdentity`. "Get DNS Records" skips CreateEmailIdentity. "Check Again" keeps a verified row verified while
  SES says so, without the `_nirantar` TXT: SES verifies a domain only when its DKIM records are in that domain's DNS.
  A platform admin can claim such a domain for a workspace without the TXT (`ownership_waived`). Anyone else still adds
  the TXT, so one workspace cannot take a domain set up for another.
- **A new domain** needs `ses:CreateEmailIdentity`. Until the role has it, the page says adding new domains "isn't
  switched on". Owner action: add this inline policy to role **nirantar-ses-sender** (account 762399037917):

```json
{
  "Version": "2012-10-17",
  "Statement": [
    {
      "Sid": "InasuitcaseWorkspaceDomainIdentities",
      "Effect": "Allow",
      "Action": ["ses:CreateEmailIdentity", "ses:GetEmailIdentity", "ses:DeleteEmailIdentity"],
      "Resource": "arn:aws:ses:ap-southeast-2:762399037917:identity/*"
    }
  ]
}
```

- **Sending list.** The VPS sends as IAM user `nirantar-vps-ses-sender`, and its policy lists the From domains it may
  use. Mirror that list on the server: `SES_SENDER_ALLOWED_DOMAINS=frannest.com,sanatanjana.com,inasuitcase.com` in
  `/etc/nirantar/api.env` and the worker's env. When it is unset, the server does not check.
  A verified domain missing from the list is not used as From: mail goes from the platform sender instead of failing.
  The page says "Ask the platform admin to allow sending from <domain>", and every platform admin gets one in-app
  notification per domain ("Allow sending from <domain>").
  To allow a domain, add it to the IAM user's policy and to `SES_SENDER_ALLOWED_DOMAINS`, then restart the API.
- **Proposal (not done).** Send with the role instead of the IAM user. The role's `ses:SendEmail` /
  `ses:SendRawEmail` on `identity/*` in this account would cover every verified domain at once, so neither the
  per-domain policy edit nor the allow list would be needed. It also removes the last long-lived AWS key from the
  server. Steps:
  1. Give the role send rights.
  2. Remove `AWS_ACCESS_KEY_ID` / `AWS_SECRET_ACCESS_KEY` from api.env. The role is used whenever no keys are set
     (`envCredentials`).
  3. Restart the API.
  4. Send a test from Platform Settings > Email.
  5. Delete the user's key.

## 6. Hourly inbound recovery (`server/src/conversations/inboundHealth.js`, `986_sms_inbound_health.sql`)

Worker, hourly, one at a time: per Twilio account in `twilio_credentials`, the numbers as Twilio lists them; for each
number whose "A message comes in" URL is THIS server's `/webhooks/sms-inbound` (and WhatsApp senders marked
`webhook_target = 'vps'`), inbound texts since `checked_until` (-10 min overlap, +3 min lag) that were never saved are
saved through the same `saveInboundSms` (`recovered: true`: no workflows, AI replies or opt-out confirmations), billed
once, logged at ERROR level. First sight of a number only sets the cursor. `POST /v1/callables/recoverMissedTexts`
(admins; `{ from, to }` or `{ days }`) recovers received and sent texts of the sub-account's numbers; re-runnable.
Not ported on purpose: the Firebase check also REPAIRS number webhooks and the TwiML App URL; on the VPS that belongs to
the phone-system owner (and this project never changes Twilio webhooks). Numbers still pointing at Firebase are
"elsewhere" and left to the Firebase check. The "keys refused" / "texts don't reach the CRM" bell notifications are
not sent (logged only): the VPS has no notify-sub-account-admins helper yet.

## 7. "Message Sent" audit + premium workflow metering

`performSmsSend` writes the Firebase `message.sent` entry (person sends only, like Firebase; workflow / bulk / Meta
template sends do not). The custom webhook step meters `workflow_premium` (`billing/metering.js meterPremiumAction`,
`hooks.chargePremiumAction`): needs the Workflow Premium Actions add-on, prepaid 0.01 USD per execution as a platform
fee, ref `wf:<step key>` (a retried step is not charged twice), test runs free, a billing refusal fails the step, any
other billing error only logs.

## Not done (and why)

- Webhook / number repair of the inbound check: owned by the phone-system work; never change Twilio config here.
- Recovery / key-refused bell notifications: no VPS helper for "notify the sub-account's admins" yet (logged instead).
- Own-SES-keys / SendGrid email modes and `sendTestEmail` on the VPS: the VPS email service has one carrier (platform SES).
- Recording settings and DLT / SMS provider screens themselves are unchanged; they work through the routed callables.
- Bulk Actions drawer batches / recipients lists still read Firestore (`BulkActionBatch`, `CampaignRecipient`) in the
  browser; the VPS endpoints exist (`/messaging/bulk/:id/batches|recipients`) for that page's switch-over.
- TriggerLinkClick history is not imported (the link counters are).
