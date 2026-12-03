# Firebase-zero: callables, Storage, URLs and webhooks

Goal: Firebase is used for **Authentication only**. No Cloud Functions, no Firebase Storage, no Firestore (section 6). This page covers the callables, file storage, hard-coded Firebase URLs and the
webhooks / OAuth callbacks that third parties call (branch `firebase-zero-callables`).

Assumption: every sub-account is served by the VPS (`/v1/public/backend-config` → `pgAccounts: ["*"]`). The web app no
longer falls back to a Cloud Function for a sub-account "still on Firebase".

## How the web app reaches the server now

* `src/lib/callable.js` keeps the `httpsCallable(functions, name)` signature, but every call goes to the VPS API:
  tenancy callables through `src/lib/tenancyApi.js`; callables with a REST counterpart to that route; everything else
  `POST <VITE_CRM_API_URL>/v1/callables/<name>` with the Firebase payload (`src/lib/callableRoutesModel.js`).
* `FIREBASE_LEFTOVERS` (same file) lists the callables the VPS does not answer yet. Only these still reach a Cloud
  Function, through `src/lib/firebaseLeftovers.js` (loaded on first use; the only file that imports
  `firebase/functions`). Owners delete their names when their port lands; when the list is empty, delete the file.
* `src/lib/firebase.js` no longer sets up Functions or Storage (`functions` is a `null` placeholder for the call sites).
* Guard: `tests/firebase-zero-guard.test.js` fails when a `src/` file (or the chat widget in `public/widget/`) imports
  `firebase/functions` / `firebase/storage` or names `cloudfunctions.net`. Allowlist: `src/lib/firebaseLeftovers.js`
  only.

### Still on Firebase

| Callables | Owner | Why |
| --- | --- | --- |
| (none of the auth callables: authConfig, authEmail, passwordReset, requestPasswordReset, bootstrapFirstAdmin, sendOtp, verifyOtp, linkPhoneNumber, revokeMySessions and pushDevice are on the VPS without an admin key, docs/vps/AUTH_ADMIN.md) | | |
| push sending | not ported | registrations are on the VPS (pushDevice); sending through FCM needs the optional service-account key, else Web Push (VAPID): a decision for the owner |
| platformHealth, agencyAffiliate | not ported | Platform Settings > Overview facts and the affiliate program |
| mediaZip | not ported | "Download as zip" in Media Storage answers "not on the new server yet" |

The bulk messaging and CRM basics callables (bulkJobs, contactsQuery, controlBulkAction, startBulkMessage,
sendBulkTestEmail, crmListAssignees, mergeContacts, migrateOpportunities, crmListContactPayments) are gone from the
web app: see "Shared libraries" below.

### Shared libraries made VPS-only (leftovers the other ports reported)

| File | Now |
| --- | --- |
| `src/lib/contactsWrite.js` | always the VPS writer (`contactsWriteModel.pgWriter`): contacts, companies, tags, merge, jobs, Recycle Bin, imports |
| `src/lib/contactsData.js` | counts, lists, search, lookups, activity feed from the contacts API only |
| `src/lib/accountStats.js` | counts with list filters (`countContactsWhere(accountId, filters)`), activities, tasks, timelines (live through the SSE stream), tag counts / paging, and contact Previous / Next through `GET /v1/accounts/:a/contacts/:id/neighbours` (`server/src/records/contactParity.js`) |
| `src/lib/crmApi.js` | assignees `GET /v1/accounts/:a/assignees`, contact payments, merge through contactsWrite; `migrateOpportunities` answers "nothing to migrate" (the importer moved deals) |
| `src/lib/firestoreCrud.js` | VPS records only (`vpsRecordsModel` collections, for the document's or the page's sub-account), SubAccount / Agency through the tenancy API, QuickNote through the **new** `/v1/me/quick-notes` (`server/src/records/quickNotes.js`, migration `999z_quick_notes.sql`); anything else answers "not available" instead of reaching Firestore |
| `src/lib/backgroundImport.js`, `src/lib/serverImport.js`, `src/lib/recycleBinApi.js` | the VPS job transports only (no bulkJobs / controlBulkAction) |
| `src/hooks/useAccountTags.js`, `BulkTagModal.jsx` | the sub-account and its tag list from the VPS |
| `src/hooks/useConversationSender.js`, `src/lib/conversationsApi.js callConversations`, `src/lib/emailService.js sendEmail`, `useTwilioNumbers` | the contact and the conversations / phone routes of the VPS for every sub-account |
| `src/components/ai/AiInsightCard.jsx` | the server reads the records itself (no page copies sent) |
| `bulkActions.js`, `appointmentsStore.js`, `SmartListsView`, `DuplicatesView`, `GHLTasksView`, `ImportWizard`, `ContactOpportunities`, `ContactContracts` | had no Firebase use of their own (Auth only); they go through the libraries above |

Known parity gaps of the VPS paths (seen while moving the page tests): the Recycle Bin rows do not show the bulk
action's title and a single restore says "Restored 1 contact." instead of the name; Affiliates referral counts use the
VPS answer (`referred_by` is not a contacts-list filter). Page tests that seed the in-memory Firebase mock reach these
VPS routes through `tests/integration/store-api.mjs` (a small fake of the VPS reads / writes answered from the mock).

## 1. Callables (status)

| Callable(s) | Status on the VPS |
| --- | --- |
| dispatchCampaign, getCampaignStats, sendCampaignTest, sendTemplateTest | served by REST (`/v1/accounts/:a/campaigns/:id/send|stats|test`, `/email-templates/:id/test`); the screens call it directly, no Firebase branch |
| sendTestEmail | `POST /v1/accounts/:a/email/test` (`src/lib/emailService.js`) |
| startMailboxOAuth, listMailboxConnections, setDefaultMailbox, disconnectMailbox | **new**: `POST /v1/callables/<name>`, same payloads / answers as `functions/src/mailbox.js` (`server/src/email/mailbox.js`); one mailbox per person and provider; Google grants revoked on disconnect |
| mailbox OAuth callback | **new**: `GET /hooks/mailbox/callback` (one redirect URI for both providers, provider from the state row), back to the app with `?mailbox_connected=&mailbox_email=` / `?mailbox_error=&mailbox_provider=` |
| socialInvite | `POST /v1/public/social/invite` (always; `src/components/marketing/social/socialApi.js`) |
| publishSite, unpublishSite | `POST /v1/accounts/:a/sites/:id/publish|unpublish` (SiteEditor, AccountSites) |
| getTwilioNumbers & the other sub-account phone callables | `/v1/accounts/:a/phone/*` (routed for every sub-account) |
| listTwilioStatuses + the agency default Twilio (`accountId: "agency_default"` / `"validate"`: getTwilioStatus, validate, save, delete, default number, country code, reprovision voice, numbers) | **new**: `POST /v1/callables/<name>` (`server/src/phone/agencyRoutes.js`), same keys and permissions as Firebase (`agency_default:<agency>`) |
| platformEmail | **new**: `POST /v1/callables/platformEmail` (`server/src/email/platformEmail.js`): `get`, `check` (SES GetAccount), `send_test`; `save` / `disconnect` / `verify_domain` / `setup_events` / `setup_inbound` answer 412 because the platform's SES account is server configuration on the VPS (`/etc/nirantar/api.env`, below) |
| getStorageUsage, recomputeContactScores | `/v1/accounts/:a/storage-usage`, `/v1/agencies/:id/storage-usage`, `/v1/accounts/:a/contacts/scores/recompute` |
| member portal callables | always the VPS (`src/lib/portalFirebase.js`; Firebase Auth only for the member sign-in) |
| everything else the app calls | was already on the VPS as `/v1/callables/<name>` (tenancy, apps, support, ideas, billing, payments, documents, AI agents, Meta, WhatsApp, Social Planner, lead ads, email identities, recordings, SMS settings) |

Not ported here (documented gaps): sending an e-mail **through** a connected Gmail / Outlook mailbox (the VPS sends from
the workspace's SES sender and records `mailbox_skipped`; conversations / email send path), and the mailbox background
sync (skeleton, `MAILBOX_SYNC_ENABLED`). Existing Firestore `MailboxConnection` records are not copied (their tokens
are sealed with the Functions' key): people reconnect Gmail / Outlook once.

## 2. Files (Firebase Storage → VPS file store)

* `src/lib/storageUpload.js` `uploadFile()` always stores on the VPS: `accounts/<a>/<area>/...` through
  `POST /v1/accounts/:a/uploads`, profile photos (`users/<uid>/...`) through the **new** `POST /v1/me/uploads` (image,
  5 MB, public link like `storage.rules` `users/{uid}`).
* Conversation attachments (`src/lib/conversationMessaging.js`), contact documents (`ContactDetail.jsx`) and Media
  Storage (`mediaApi.js`) use only the VPS file store; nothing deletes from the old bucket from the browser.
* Support / suggestion screenshots were already sent to the VPS (`support` / `ideas` callables store them under
  `support/` and `suggestions/`).

### Moving the remaining Storage files (owner-run)

`migration/storage/firebase-zero-files.sh` refreshes the local mirror (read-only against Google, resumable) for every
live sub-account (`accounts/<id>/`) plus `users/`, `support/` and `suggestions/`, then copies the objects to the VPS file
store keeping their paths, **never overwriting** a file the VPS already has (`tar --skip-old-files`), and fixes owner /
modes. Links written by the importer (`/api/v1/files/<path>`) resolve once the file is there.

```bash
# dry run: what is mirrored and how many objects are not on the VPS yet (production file store)
migration/storage/firebase-zero-files.sh --mirror /c/nirantar-migration-data/storage/firebase-zero --dry-run
# copy to production (sub-accounts from the VPS backend-config; or --accounts ids.txt, one id per line)
migration/storage/firebase-zero-files.sh --mirror /c/nirantar-migration-data/storage/firebase-zero --target production
# staging first, if you like
migration/storage/firebase-zero-files.sh --mirror /c/nirantar-migration-data/storage/firebase-zero --target staging
```

Env: `KEY` (ssh key, default `~/.ssh/nirantar_vps_ed25519`), `HOST` (default `deploy@189.72.185.30`), optional
`GOOGLE_OAUTH_ACCESS_TOKEN` (else the firebase-tools login, as for `sync.mjs`), `API` (default
`https://crm.inasuitcase.com/api`). Re-runnable. Nothing in Firebase is changed or deleted.

## 3. Firebase URLs → the VPS

| Where | Now |
| --- | --- |
| `src/lib/functionsBaseUrl.js` (`functionsBaseUrl`, `triggerLinkUrl`, `countdownTimerEmbedUrl`) | `<app origin>/api` (`VITE_CRM_API_URL`): `/v1/hooks/links/<key>`, `/v1/public/countdown-timers/<id>` |
| `src/lib/agencyApi.js` public REST API base | `<app origin>/api/v1` |
| `src/lib/errorReporting.js` + `/status` page | **new** `POST /v1/public/client-errors`, `GET /v1/public/system-health` (`server/src/ops/clientHealth.js`) |
| `src/lib/recordingService.js` | signed VPS links only (`/v1/accounts/:a/recordings/:sid/link`) |
| `src/components/documents/render/renderModel.js` | `/api/v1/public/documents` |
| `src/components/settings/subaccount/chatWidgetModel.js`, `public/widget/chat.js`, `public/widget/frame.js` | `/api/v1/public/chat` on the CRM host, also for snippets pasted before (no `backend=vps` needed) |
| `src/components/sites/publicApi.js` | `/api/sitesPublic/*`, `/api/submitForm` (Caddy serves both on customers' domains too) |
| `src/pages/account/AccountReputation.jsx` | `/api/v1/public/reviews/<account>/<token>.js` |
| `src/pages/account/AccountWorkflowBuilder.jsx` / `workflowModel.buildWebhookUrl` | `/api/v1/hooks/workflows/<id>/<secret>` |
| `src/components/platform/settings/PaymentsSection.jsx` | Razorpay webhook `/api/v1/hooks/payments/razorpay` |
| `src/lib/appUrls.js` `DEFAULT_APP_ORIGIN`, `src/lib/seo.js`, `public/robots.txt|sitemap.xml|llms.txt` | `https://crm.inasuitcase.com` (production builds still set `VITE_APP_ORIGIN`) |
| `src/components/sites/SiteEditor.jsx` custom domains | only the VPS DNS records (Firebase Hosting `*.web.app` CNAME removed) |

## 4. Webhooks and OAuth callbacks: re-register at the providers

`<host>` = `crm.inasuitcase.com`. Caddy (`deploy/vps/caddy/Caddyfile`, `app_site`, used by the technical host AND the
brand hosts) now also answers the old Firebase Hosting paths `/oauth/mailbox/callback`, `/oauth/calendar/callback` and
`/webhooks/ses-events`, so for those only the **host** changes.

| Provider | Where to change it | New URL |
| --- | --- | --- |
| Google Cloud (Gmail mailbox) | console.cloud.google.com → APIs & Services → Credentials → the OAuth 2.0 Web client → Authorized redirect URIs (add) | `https://<host>/oauth/mailbox/callback` (or `https://<host>/api/hooks/mailbox/callback`); then set `MAILBOX_OAUTH_REDIRECT_URI` to the same value |
| Microsoft Entra (Outlook mailbox) | entra.microsoft.com → App registrations → the app → Authentication → Web → Redirect URIs | `https://<host>/oauth/mailbox/callback` |
| Google Cloud (Google Calendar) | same OAuth client (or the calendar one) → Authorized redirect URIs | `https://<host>/oauth/calendar/callback` (or `https://<host>/api/v1/calendar-oauth/callback`); set `CALENDAR_OAUTH_REDIRECT_URI` to it |
| Microsoft Entra (Outlook calendar) | the calendar app registration → Authentication → Redirect URIs | `https://<host>/oauth/calendar/callback` |
| Meta (Messenger / Instagram / WhatsApp / lead ads) | developers.facebook.com → the app → Webhooks (Page, Instagram, WhatsApp Business Account) → Callback URL | `https://<host>/api/hooks/meta` (Page + Instagram + leadgen field), `https://<host>/api/hooks/whatsapp` (WhatsApp); lead ads only app: `https://<host>/api/hooks/meta/leadgen` |
| Meta (Facebook Login for Page connect / Social Planner) | the app → Facebook Login → Settings → Valid OAuth Redirect URIs | `https://<host>/api/hooks/meta/oauth`, `https://<host>/api/hooks/social/oauth` |
| Razorpay | dashboard.razorpay.com → Account & Settings → Webhooks (Test and Live) | `https://<host>/api/v1/hooks/payments/razorpay` (events payment.captured, order.paid, payment.failed, refund.processed). Platform-billing Razorpay charges are not wired on the VPS yet (docs/vps/BILLING.md) |
| Stripe (legacy) | dashboard.stripe.com → Developers → Webhooks | **delete** the endpoint `https://us-central1-nirantarcrm.cloudfunctions.net/stripeWebhook` (Razorpay replaces Stripe; the VPS has no Stripe webhook) |
| Amazon SNS (SES events) | AWS console → SNS → the events topic (`nirantar-ses-events`) → Subscriptions → create HTTPS subscription; delete the cloudfunctions / web.app one | `https://<host>/api/hooks/ses-events` (or `https://<host>/webhooks/ses-events`); add the topic ARN to `SES_SNS_TOPIC_ARNS` |
| Amazon SES receiving (`/webhooks/ses-inbound`) | SES → Email receiving → rule set → the SNS topic subscription | **not on the VPS yet** (inbound e-mail replies → conversations port): leave on Firebase until that port lands |
| SendGrid inbound parse / event webhook (`/webhooks/email-inbound`, `/webhooks/sendgrid-events`) | app.sendgrid.com → Settings → Inbound Parse / Mail Settings → Event Webhook | **not on the VPS** (SendGrid is not a VPS carrier); switch them off when the workspaces using SendGrid move to SES |
| Twilio (SMS / voice) | console.twilio.com → Phone Numbers → each number, and the TwiML App | `https://<host>/webhooks/sms-inbound`, `/webhooks/message-status`, `/webhooks/voice-inbound`, TwiML App voice URL `https://<host>/webhooks/voice-outbound` — or the per-sub-account "Repair webhooks" button (`/v1/accounts/:a/phone/webhooks/repair`) |
| MSG91 | MSG91 panel → delivery report URL | `https://<host>/api/v1/hooks/msg91?...` (unchanged, already VPS) |
| Public forms / sites / REST API | nothing to re-register: `/api/submitForm`, `/api/sitesPublic/*`, `/s/*`, `/api/v1/contacts...` are served by the VPS on every host | — |
| Sign-in with phone / e-mail OTP | — | off without a service-account key (a custom token is needed); password, Google and e-mailed links work (docs/vps/AUTH_ADMIN.md) |

## 5. Server settings (`/etc/nirantar/api.env`)

* Mailboxes: `GOOGLE_OAUTH_CLIENT_ID`, `GOOGLE_OAUTH_CLIENT_SECRET`, `MICROSOFT_OAUTH_CLIENT_ID`,
  `MICROSOFT_OAUTH_CLIENT_SECRET`, `MICROSOFT_OAUTH_TENANT` (default `common`), `MAILBOX_OAUTH_REDIRECT_URI`
  (default `PUBLIC_API_URL` + `/hooks/mailbox/callback`), `CREDENTIALS_KEY` (seals the tokens), `CORS_ORIGINS` /
  `APP_ALLOWED_ORIGINS` (where the callback may send the browser back).
* Platform email (Platform Settings > Email reads them; changes happen here): `AWS_ROLE_ARN` +
  `AWS_WEB_IDENTITY_TOKEN_FILE` or `AWS_ACCESS_KEY_ID` / `AWS_SECRET_ACCESS_KEY`, `SES_REGION`, `EMAIL_FROM`,
  `EMAIL_FROM_NAME`, `EMAIL_REPLY_TO`, `SES_CONFIGURATION_SET`, `SES_SNS_TOPIC_ARNS`.
* Agency default Twilio: browser-calling setup needs `TWILIO_WRITES=on` and an https `PUBLIC_BASE_URL`, as for
  sub-accounts.

## 6. Firestore → the VPS (branch `firebase-zero-firestore`)

`src/lib/firebase.js` sets up **Authentication only**: no `getFirestore`, no `db`. No file under `src/` imports
`firebase/firestore` (`tests/firebase-zero-guard.test.js`: the OTHERS list is empty and must stay empty;
`tests/firestore-account-switch.test.js`: no Firestore write helper anywhere). Every sub-account is on the VPS, so the
"is this account on the VPS?" branches were removed and only the VPS path kept; `accountOnVps` still exists for the
callers that read it.

| Area | Now |
| --- | --- |
| shared libraries | `vpsRecords.js` (field sentinels from the new `src/lib/fieldValues.js`: deleteField, serverTimestamp, arrayUnion, arrayRemove, increment), `accountDocs.js`, `accountStore.js` VPS only; `tenantScope.js` reads the sub-accounts in reach from `GET /v1/tenancy/sub-accounts` and their documents per sub-account (`agencyVps.js`, Contact / Activity bounded); `scopedContacts.js` merges per sub-account; agency Dashboard totals from `GET /v1/agencies/:id/dashboard` only |
| conversations | inbox messages, read / unread / star, states, notes, scheduled messages, analytics, trigger links, AI suggestions, chat sessions, message extras: the conversations API (`conversationsApi.js`); inbox preferences on the person's profile (`PATCH /v1/me/profile`); live through the SSE stream |
| automation, sites, documents | `workflowsStore.js` / builder through the workflow API (edit conflicts: the server's 409); runs and stats `listRunsPage` / `runStats`; version history through the VPS clients; forms, submissions, site editor, sites list through `sitesApi`; documents through the documents API |
| marketing, reputation, AI agents | campaigns, templates, statistics, prospecting, affiliates, brand boards, media library (list / folders / files / status / download), memberships, social planner, reviews, AI agents: their VPS modules. Media actions the server does not offer (stock images, import by URL, Drive / Canva, AI images, "used in") answer "not available on the new server yet"; `mediaZip` stays with the leftovers port |
| dialer, search, settings | calls and after-call notes `conversationsApi` (`/calls/log`, `/messages?types=call`), quick notes `/v1/me/quick-notes`, companies `pgListCompanies`, search through contacts / deals / appointments / tenancy lists, import history `pgListJobs`, chat widgets, URL redirects, recordings (`/recordings*`), Launchpad and Account Settings through the tenancy / dashboard routes; `csvHelper.batchImportContacts` needs the caller's writer (imports run on the server) |

No new server routes were needed: every read / write above already had a VPS route. Page tests seed the in-memory
Firebase mock and reach these routes through `tests/integration/store-api.mjs` (now also: conversations messages /
states / notes / scheduled messages, `/v1/me` profile, and a live stream that turns every mock change into a
`resync` event).
