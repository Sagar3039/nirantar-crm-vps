# Firebase-zero: callables, Storage, push, inbound e-mail, URLs and webhooks

Goal: Firebase is used for **Authentication only** (sign-in and ID tokens). No Cloud Functions, no Firebase Storage, no
Firebase Cloud Messaging, no Firestore. This page covers the callables, file storage, browser push, inbound e-mail,
hard-coded Firebase URLs and the webhooks / OAuth callbacks that third parties call (branches
`firebase-zero-callables`, then `firebase-zero-leftovers`).

Assumption: every sub-account is served by the VPS (`/v1/public/backend-config` → `pgAccounts: ["*"]`). The web app no
longer falls back to a Cloud Function for a sub-account "still on Firebase".

## How the web app reaches the server now

* `src/lib/callable.js` keeps the `httpsCallable(functions, name)` signature, but every call goes to the VPS API:
  tenancy callables through `src/lib/tenancyApi.js`; callables with a REST counterpart to that route; everything else
  `POST <VITE_CRM_API_URL>/v1/callables/<name>` with the Firebase payload (`src/lib/callableRoutesModel.js`).
* No callable reaches Cloud Functions any more: the leftovers list and `src/lib/firebaseLeftovers.js` are gone. The auth
  callables (agent z1, `server/src/admin/signIn.js`, docs/vps/AUTH_ADMIN.md) and `pushDevice`, `platformHealth`,
  `agencyAffiliate`, `mediaZip` (this port) are VPS callables like the rest.
* `src/lib/firebase.js` sets up **Authentication only** (`firebase/auth` on the app of `src/lib/firebaseApp.js`, which
  also starts App Check when the build has a site key). `functions` is a `null` placeholder for the call sites. There is
  no `db`: nothing in the web app uses Firestore (section 11).
* Guard: `tests/firebase-zero-guard.test.js` (z1's tenancy rules and this port's rules together):
  * every `src/` file and the chat widget may import `firebase/app` and `firebase/auth`; anything else fails:
    `firebase/functions`, `firebase/storage`, `firebase/messaging`, any other Firebase module (static, dynamic or
    `require`), the Firebase CDN, a `cloudfunctions.net` address. Only `src/lib/appCheck.js` may import
    `firebase/app-check` (App Check for Authentication);
  * there is no leftovers list and no `firebaseLeftovers.js`; the auth / push / platform callables route to the VPS;
  * `src/lib/firebase.js` imports `firebase/auth` only, `src/lib/firebaseApp.js` `firebase/app` only;
  * no Firestore anywhere (`firebase/firestore`, or `db` from `@/lib/firebase`): `FIRESTORE_PORT` is empty and must
    stay empty, `src/lib/firestoreLegacy.js` is gone (branch `firebase-zero-firestore`, section 11);
  * the tenancy / users / admin / sign-in / push files (`OWNED`, z1) never use Firestore, and every callable they call
    exists on the VPS.

### Still on Firebase

| Callables | Owner | Why |
| --- | --- | --- |
| (none: the last Firestore reads / writes moved to the VPS API in `firebase-zero-firestore`, section 11) | | |

Nothing else. The auth callables (authConfig, authEmail, passwordReset, requestPasswordReset, bootstrapFirstAdmin,
sendOtp, verifyOtp, linkPhoneNumber, revokeMySessions) are on the VPS without an admin key (docs/vps/AUTH_ADMIN.md).
Ported in `firebase-zero-leftovers` (sections 6 to 8): `pushDevice` + the push of bell entries (Web Push / VAPID, the
one push implementation: z1's FCM version and its `push_devices` table were removed when the branches met),
`platformHealth`, `agencyAffiliate`, `mediaZip`, sending through a connected Gmail / Outlook mailbox, the mailbox inbox
sync and token refresh, `/webhooks/ses-inbound`, `/webhooks/email-inbound`, `/webhooks/sendgrid-events`. The website
chat window (`public/widget/frame.js`) no longer contains the Firebase SDK either (it always used the VPS chat API).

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

| pushDevice | **new**: `POST /v1/callables/pushDevice` (`server/src/push`): `config` / `register` / `unregister` / `status` / `test` (section 6) |
| platformHealth | **new**: `POST /v1/callables/platformHealth` (`server/src/ops/platformHealth.js`), platform admins, same answer shape as `functions/src/agency/health.js` |
| agencyAffiliate | **new**: `POST /v1/callables/agencyAffiliate` (same file): `{ code, link, signups, total, active }`, agency owner / platform admin |
| mediaZip | **new**: `POST /v1/callables/mediaZip` (`server/src/files/mediaZip.js`): `{ url, file_name, size_bytes, files, missing }`; the link (`GET /v1/media-zips/:id?exp=&sig=`, 1 hour) streams the zip from the VPS file store, nothing is copied |
| mediaLibrary | **new**: `POST /v1/callables/mediaLibrary` (`server/src/files/mediaLibrary.js`): every action of `functions/src/media/api.js` (stock search / import, import by URL, Google Drive, Canva, AI images, "used in", download link, usage, Platform Settings apps) with the same permissions; `GET /v1/accounts/:a/media/status` reports what is set up; OAuth callback `GET /hooks/media/callback` (section 12) |

Existing Firestore `MailboxConnection` records are not copied (their tokens are sealed with the Functions' key): people
reconnect Gmail / Outlook once (section 7).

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
brand hosts) now also answers the old Firebase Hosting paths `/oauth/mailbox/callback`, `/oauth/calendar/callback`,
`/webhooks/ses-events`, `/webhooks/ses-inbound`, `/webhooks/email-inbound` (query string kept) and
`/webhooks/sendgrid-events`, so for those only the **host** changes.

| Provider | Where to change it | New URL |
| --- | --- | --- |
| Google Cloud (Gmail mailbox) | console.cloud.google.com → APIs & Services → Credentials → the OAuth 2.0 Web client → Authorized redirect URIs (add) | `https://<host>/oauth/mailbox/callback` (or `https://<host>/api/hooks/mailbox/callback`); then set `MAILBOX_OAUTH_REDIRECT_URI` to the same value |
| Microsoft Entra (Outlook mailbox) | entra.microsoft.com → App registrations → the app → Authentication → Web → Redirect URIs | `https://<host>/oauth/mailbox/callback` |
| Google Cloud (Google Calendar) | same OAuth client (or the calendar one) → Authorized redirect URIs | `https://<host>/oauth/calendar/callback` (or `https://<host>/api/v1/calendar-oauth/callback`); set `CALENDAR_OAUTH_REDIRECT_URI` to it |
| Microsoft Entra (Outlook calendar) | the calendar app registration → Authentication → Redirect URIs | `https://<host>/oauth/calendar/callback` |
| Google Cloud (Media Storage "Connect Drive") | the same Web OAuth client → Authorized redirect URIs (add); APIs & Services → enable the Google Drive API and the Google Picker API | `https://<host>/api/hooks/media/callback` (`MEDIA_OAUTH_REDIRECT_URI`, default `PUBLIC_API_URL` + `/hooks/media/callback`); remove the old `.../mediaOAuthCallback` Cloud Functions URL |
| Canva developer portal (Media Storage "Connect Canva") | canva.com/developers → Your integrations → the integration → Authentication → Authorized redirects | `https://<host>/api/hooks/media/callback` |
| Meta (Messenger / Instagram / WhatsApp / lead ads) | developers.facebook.com → the app → Webhooks (Page, Instagram, WhatsApp Business Account) → Callback URL | `https://<host>/api/hooks/meta` (Page + Instagram + leadgen field), `https://<host>/api/hooks/whatsapp` (WhatsApp); lead ads only app: `https://<host>/api/hooks/meta/leadgen` |
| Meta (Facebook Login for Page connect / Social Planner) | the app → Facebook Login → Settings → Valid OAuth Redirect URIs | `https://<host>/api/hooks/meta/oauth`, `https://<host>/api/hooks/social/oauth` |
| Razorpay | dashboard.razorpay.com → Account & Settings → Webhooks (Test and Live) | `https://<host>/api/v1/hooks/payments/razorpay` (events payment.captured, order.paid, payment.failed, refund.processed). Platform-billing Razorpay charges are not wired on the VPS yet (docs/vps/BILLING.md) |
| Stripe (legacy) | dashboard.stripe.com → Developers → Webhooks | **delete** the endpoint `https://us-central1-nirantarcrm.cloudfunctions.net/stripeWebhook` (Razorpay replaces Stripe; the VPS has no Stripe webhook) |
| Amazon SNS (SES events) | AWS console → SNS → the events topic (`nirantar-ses-events`) → Subscriptions → create HTTPS subscription; delete the cloudfunctions / web.app one | `https://<host>/api/hooks/ses-events` (or `https://<host>/webhooks/ses-events`); add the topic ARN to `SES_SNS_TOPIC_ARNS` |
| Amazon SES receiving (`/webhooks/ses-inbound`) | AWS console → SNS → the inbound topic (the one the SES receipt rule publishes to) → Subscriptions → create HTTPS subscription; delete the cloudfunctions / web.app one | `https://<host>/webhooks/ses-inbound` (Caddy → `/hooks/ses-inbound`); set `SES_INBOUND_TOPIC_ARN` to the topic ARN first, the subscription confirms itself |
| SendGrid Inbound Parse (`/webhooks/email-inbound`) | app.sendgrid.com → Settings → Inbound Parse → the host of the inbound domain → Destination URL ("POST the raw, full MIME message" OFF) | `https://<host>/webhooks/email-inbound?key=<INBOUND_EMAIL_WEBHOOK_KEY>` (only when the inbound domain's MX points at SendGrid instead of SES) |
| SendGrid Event Webhook (`/webhooks/sendgrid-events`) | app.sendgrid.com → Settings → Mail Settings → Event Webhook (each SendGrid account a workspace connected) → HTTP Post URL; Signed Event Webhook ON | `https://<host>/webhooks/sendgrid-events`; copy the verification key into `SENDGRID_WEBHOOK_PUBLIC_KEY` (comma separated for several accounts) |
| Twilio (SMS / voice) | console.twilio.com → Phone Numbers → each number, and the TwiML App | `https://<host>/webhooks/sms-inbound`, `/webhooks/message-status`, `/webhooks/voice-inbound`, TwiML App voice URL `https://<host>/webhooks/voice-outbound` — or the per-sub-account "Repair webhooks" button (`/v1/accounts/:a/phone/webhooks/repair`) |
| MSG91 | MSG91 panel → delivery report URL | `https://<host>/api/v1/hooks/msg91?...` (unchanged, already VPS) |
| Public forms / sites / REST API | nothing to re-register: `/api/submitForm`, `/api/sitesPublic/*`, `/s/*`, `/api/v1/contacts...` are served by the VPS on every host | — |
| Sign-in with phone / e-mail OTP | — | off without a service-account key (a custom token is needed); password, Google and e-mailed links work (docs/vps/AUTH_ADMIN.md) |

## 5. Server settings (`/etc/nirantar/api.env`, also `staging-api.env`)

Every variable the Firebase-zero ports read (restart the api + worker containers after a change). `server/.env.example`
lists them too. Never commit a value.

| Variable | Needed for | Notes |
| --- | --- | --- |
| `PUBLIC_API_URL`, `PUBLIC_BASE_URL`, `CORS_ORIGINS` / `APP_ALLOWED_ORIGINS` / `APP_ORIGIN` | links, OAuth callbacks, return URLs | already set by `init-secrets.sh` |
| `CREDENTIALS_KEY` (+ `CREDENTIALS_KEY_OLD` while rotating) | mailbox tokens, Twilio / SES / SendGrid keys stored in PostgreSQL | already set; never overwrite |
| `STREAM_SECRET` or `FILES_SIGNING_SECRET` | signed file links, the Media Storage zip link | already set |
| `GOOGLE_OAUTH_CLIENT_ID`, `GOOGLE_OAUTH_CLIENT_SECRET` | Gmail connect / send / sync | the Web OAuth client of the Google Cloud project |
| `MICROSOFT_OAUTH_CLIENT_ID`, `MICROSOFT_OAUTH_CLIENT_SECRET`, `MICROSOFT_OAUTH_TENANT` (default `common`) | Outlook connect / send / sync | the Entra app registration |
| `MAILBOX_OAUTH_REDIRECT_URI` | both mailbox providers | default `PUBLIC_API_URL` + `/hooks/mailbox/callback`; use `https://<host>/oauth/mailbox/callback` if that is what is registered |
| `MAILBOX_SYNC_ENABLED` | the inbox sync job | on by default when a provider is configured; `false` switches only the sync off |
| `VAPID_PUBLIC_KEY`, `VAPID_PRIVATE_KEY`, `VAPID_SUBJECT` | browser push | generated by `deploy/vps/init-secrets.sh` (or `cd server && npm run vapid:keys`); subject `mailto:<platform owner>` (`VAPID_CONTACT=` when running the script); keep the pair |
| `WEB_PUSH_EXTRA_HOSTS` | browser push | optional: extra push-service hosts (comma separated) besides FCM, Mozilla, Apple and Windows |
| `SES_INBOUND_DOMAIN` (or `INBOUND_EMAIL_DOMAIN`) | reply+ addresses, SES / SendGrid inbound | the domain whose MX points at SES receiving (the value the Firebase platform record had in `ses.inbound_domain`) |
| `SES_INBOUND_TOPIC_ARN` | `/webhooks/ses-inbound` | the only topic accepted |
| `SES_INBOUND_BUCKET` | `/webhooks/ses-inbound` (S3 action) | the bucket the receipt rule writes to; the VPS AWS identity needs `s3:GetObject` on it |
| `SES_REGION` | sending, and the inbound bucket region when the topic ARN has none | default `ap-southeast-2` |
| `INBOUND_EMAIL_WEBHOOK_KEY` | reply+ route tokens, SendGrid Inbound Parse `?key=` | **the value the Cloud Functions had** (Secret Manager / functions env): with it, replies to mail the Functions sent are routed without importing `EmailReplyRoute` |
| `SENDGRID_WEBHOOK_PUBLIC_KEY` | `/webhooks/sendgrid-events` | verification key(s) of the Signed Event Webhook, comma separated; without it events are refused |
| `AWS_ROLE_ARN` + `AWS_WEB_IDENTITY_TOKEN_FILE`, or `AWS_ACCESS_KEY_ID` / `AWS_SECRET_ACCESS_KEY` | SES sending, platform email, the inbound S3 read | as before |
| `EMAIL_FROM`, `EMAIL_FROM_NAME`, `EMAIL_REPLY_TO`, `SES_CONFIGURATION_SET`, `SES_SNS_TOPIC_ARNS` | platform email (Platform Settings > Email reads them) | as before |
| `TWILIO_WRITES=on`, https `PUBLIC_BASE_URL` | agency default Twilio browser calling | as for sub-accounts |
| `ANTHROPIC_API_KEY`, `BILLING_PROVIDER`, `RAZORPAY_KEY_ID` | facts shown by Platform Settings > Overview (`platformHealth`) | read only |
| `PEXELS_API_KEY` | Media Storage stock images (search + import) | Pexels API key (pexels.com/api); without it the Stock tab shows "not set up" |
| `OPENAI_API_KEY`, `MEDIA_AI_IMAGE_MODEL` (default `gpt-image-1`) | Media Storage AI images | OpenAI Images API; every image is metered as `ai_image` (rate card) |
| `GOOGLE_OAUTH_CLIENT_ID`, `GOOGLE_OAUTH_CLIENT_SECRET`, `GOOGLE_PICKER_API_KEY`, `CREDENTIALS_KEY`, `MEDIA_OAUTH_REDIRECT_URI` | Media Storage Google Drive import | the Gmail OAuth client; the Picker browser key (`AIza...`, restricted to the Picker API and the app's hosts) may instead be saved in Platform Settings > Media Storage apps |
| `CANVA_CLIENT_ID`, `CANVA_CLIENT_SECRET`, `CREDENTIALS_KEY`, `MEDIA_OAUTH_REDIRECT_URI` | Media Storage Canva import | Canva Connect integration (scopes `design:meta:read`, `design:content:read`, `profile:read`); may instead be saved in Platform Settings > Media Storage apps (secret sealed with `CREDENTIALS_KEY`); an env pair wins |

## 6. Browser push (Web Push / VAPID instead of Firebase Cloud Messaging)

* Server: `server/src/push/webPush.js` (VAPID JWT ES256 + RFC 8291 aes128gcm encryption on `node:crypto`, no new
  dependency; only https endpoints of the browsers' push services are accepted), `server/src/push/index.js` (the
  `pushDevice` callable, table `push_subscriptions`, migration `999zb_firebase_zero_leftovers.sql`).
* Same triggers as the bell: the worker (`startPushWorker`, every 5 s) takes every `staff_notifications` row of the last
  hour that was not pushed yet (`pushed_at`), whoever wrote it (workflows, conversations, forms, billing, admin, ...),
  and sends it to its owner's browsers unless the owner's switches say no (`Users.notifications`: `in_app`, `push`,
  `push_<group>`; the groups of `functions/src/push/prefs.js`). Browsers the push service reports gone (404 / 410) are
  removed; browsers unused for 270 days are dropped; at most 10 per person.
* Browser: `src/lib/push/pushClient.js` fetches the public key from the API, subscribes with `PushManager`, registers
  the subscription; the service worker (`src/lib/pwa/serviceWorkerSource.js`) already shows `{ data }` messages and
  handles `notificationclick`. Browsers that had push on with FCM are moved to Web Push at the next app start.
* One implementation, one worker, one table: z1's FCM `pushDevice` (`server/src/admin/push.js`, `push_devices`, the admin
  worker's push timer) was removed when the branches were merged, so a bell entry is pushed once. `push_devices` held
  FCM tokens, which Web Push cannot use: migration `999zb` drops it and the importer no longer loads `PushDevice`;
  those browsers re-register for Web Push by themselves at the next app start.
* Firebase console: nothing to do (Cloud Messaging is no longer used; `VITE_FCM_VAPID_KEY` is not read any more).

## 7. Connected Gmail / Outlook mailboxes

* Send (`server/src/email/mailboxMail.js`): the conversation composer sends through the person's mailbox (the chosen
  `mailboxProvider`, else their default connected mailbox) unless `transport` is `workspace` / `sendgrid`; workflow email
  steps send through the workflow owner's mailbox while the owner still has access (unless the step picked a service
  transport; a chosen mailbox that is gone falls back to the workspace sender). Gmail `users.messages.send` (raw MIME,
  media upload with attachments), Microsoft Graph `/me/sendMail` (`saveToSentItems`, 3 MB of attachments).
* Tokens: the sealed access token while it has 5 minutes left, else a refresh (a rotated refresh token is stored);
  `invalid_grant` / `unauthorized_client` / `interaction_required` marks the mailbox "needs reconnect" (My Profile).
* Inbox sync (`server/src/email/mailboxSync.js`, worker job in `startEmailWorker`, every minute): one worker per mailbox
  (`sync_lease_until`), each mailbox every 2 minutes at most. Gmail: cursor = `historyId` (`users.history.list`,
  `messageAdded` + `INBOX`; first run = the profile's historyId + inbox mail of the last day; an expired cursor starts
  again). Outlook: cursor = the Graph delta link of the inbox (first run: the last day). Mail from a contact of a
  sub-account the owner can open becomes an inbound e-mail in that contact's conversation (deduped by Message-ID).
* Reply-To on workspace e-mail: `reply+<token>@<SES_INBOUND_DOMAIN>` (route in `email_reply_routes`); mailbox e-mail is
  answered into the mailbox, where the sync picks it up (as on Firebase).

## 8. Inbound e-mail and SendGrid events

* `/webhooks/ses-inbound` (`server/src/email/inbound.js`): SNS signature checked (`verifySnsSignature`, certificate
  host and region checked), only `SES_INBOUND_TOPIC_ARN`, only mail for the inbound domain; subscription confirmation
  only towards `sns.<region>.amazonaws.com` of that topic. S3 action (read with SigV4 from `SES_INBOUND_BUCKET`, up to
  40 MB) or SNS action (content in the notification). Spam / virus verdicts dropped, unverified senders marked, each SES
  message claimed once (`email_inbound_seen`, pruned after 7 days). Attachments go to
  `accounts/<a>/conversations/inbound/...` in the VPS file store.
* `/webhooks/email-inbound`: SendGrid Inbound Parse (multipart), `?key=` when `INBOUND_EMAIL_WEBHOOK_KEY` is set.
* Reply routes: a `reply+<token>` without a row (mail the Cloud Functions sent) is found from the sender's address (the
  contact whose HMAC token it is), so the Firestore `EmailReplyRoute` collection does not need importing as long as
  `INBOUND_EMAIL_WEBHOOK_KEY` keeps its Firebase value.
* `/webhooks/sendgrid-events` (`server/src/email/sendgridEvents.js`): ECDSA signature over timestamp + body (10 minutes
  skew), events normalized to the SES event shape and applied by the same `applyEvent` (recipient rows, campaign
  counters, DND / suppression, receipts).

## 9. Provider console changes (owner checklist)

1. **Google Cloud** (project of the Gmail OAuth client): Gmail API enabled; OAuth consent screen scopes `gmail.send`
   and `gmail.modify` (sync reads the inbox; restricted scope: Google verification is needed for external users);
   redirect URI as in section 4.
2. **Microsoft Entra**: API permissions (delegated) `offline_access`, `openid`, `email`, `Mail.ReadWrite`, `Mail.Send`
   (admin consent where the tenant requires it); redirect URI as in section 4.
3. **AWS**: SES receiving rule set (active) for the inbound domain with an S3 action into `SES_INBOUND_BUCKET` and an
   SNS notification to the inbound topic; HTTPS subscription `https://<host>/webhooks/ses-inbound` on that topic (remove
   the Firebase one); the VPS AWS identity (role or keys) gets `s3:GetObject` on the bucket. The SES events topic as in
   section 4.
4. **SendGrid** (only for workspaces that connected their own SendGrid key): Event Webhook URL + Signed Event Webhook
   (copy the verification key to `SENDGRID_WEBHOOK_PUBLIC_KEY`); Inbound Parse URL only if a domain receives through
   SendGrid.
5. **Firebase**: nothing new. Cloud Messaging, Functions and Storage are no longer used by the web app; Authentication stays.

## 10. What is left, and what only a real provider can verify

Left on Firebase:
* Firebase Authentication itself (sign-in, ID tokens, App Check for it when a site key is set). Nothing of z1's auth
  admin is left on Firebase (docs/vps/AUTH_ADMIN.md: code sign-in stays off without a service-account key).

Tested with fakes only (needs the real provider once deployed): delivery through FCM / Mozilla / Apple / Windows push
services (the encryption and VAPID JWT are checked against the RFC algorithm, not against a live service; iOS needs the
Home Screen app); Gmail / Graph send, token refresh and the history / delta sync against real accounts (and Google's
verification for `gmail.modify`); SES receiving through SNS + S3 (real SNS certificates, the bucket policy, the SigV4 S3
read); SendGrid Inbound Parse and the Signed Event Webhook with a real key; the Media Storage zip with large real files.

## 11. Firestore → the VPS (branch `firebase-zero-firestore`)

`src/lib/firebase.js` sets up **Authentication only**: no `getFirestore`, no `db`. No file under `src/` imports
`firebase/firestore` (`tests/firebase-zero-guard.test.js`: `FIRESTORE_PORT` is empty and must stay empty,
`src/lib/firestoreLegacy.js` is deleted; `tests/firestore-account-switch.test.js`: no Firestore write helper anywhere). Every sub-account is on the VPS, so the
"is this account on the VPS?" branches were removed and only the VPS path kept; `accountOnVps` still exists for the
callers that read it.

| Area | Now |
| --- | --- |
| shared libraries | `vpsRecords.js` (field sentinels from the new `src/lib/fieldValues.js`: deleteField, serverTimestamp, arrayUnion, arrayRemove, increment), `accountDocs.js`, `accountStore.js` VPS only; `tenantScope.js` reads the sub-accounts in reach from `GET /v1/tenancy/sub-accounts` and their documents per sub-account (`agencyVps.js`, Contact / Activity bounded); `scopedContacts.js` merges per sub-account; agency Dashboard totals from `GET /v1/agencies/:id/dashboard` only |
| conversations | inbox messages, read / unread / star, states, notes, scheduled messages, analytics, trigger links, AI suggestions, chat sessions, message extras: the conversations API (`conversationsApi.js`); inbox preferences on the person's profile (`PATCH /v1/me/profile`); live through the SSE stream |
| automation, sites, documents | `workflowsStore.js` / builder through the workflow API (edit conflicts: the server's 409); runs and stats `listRunsPage` / `runStats`; version history through the VPS clients; forms, submissions, site editor, sites list through `sitesApi`; documents through the documents API |
| marketing, reputation, AI agents | campaigns, templates, statistics, prospecting, affiliates, brand boards, media library (list / folders / files / status / download, and since `media-library-vps` stock images, import by URL, Drive / Canva, AI images and "used in" through the VPS `mediaLibrary` callable, section 12), memberships, social planner, reviews, AI agents: their VPS modules |
| dialer, search, settings | calls and after-call notes `conversationsApi` (`/calls/log`, `/messages?types=call`), quick notes `/v1/me/quick-notes`, companies `pgListCompanies`, search through contacts / deals / appointments / tenancy lists, import history `pgListJobs`, chat widgets, URL redirects, recordings (`/recordings*`), Launchpad and Account Settings through the tenancy / dashboard routes; `csvHelper.batchImportContacts` needs the caller's writer (imports run on the server) |

No new server routes were needed: every read / write above already had a VPS route. Page tests seed the in-memory
Firebase mock and reach these routes through `tests/integration/store-api.mjs` (now also: conversations messages /
states / notes / scheduled messages, `/v1/me` profile, and a live stream that turns every mock change into a
`resync` event).

## 12. Media Storage outside sources (branch `media-library-vps`)

The `mediaLibrary` callable of `functions/src/media` is ported to `server/src/files/mediaLibrary.js`
(`POST /v1/callables/mediaLibrary`, `GET /v1/accounts/:a/media/status`, `GET /hooks/media/callback`). The provider code
is the Firebase code, vendored unchanged (`server/src/files/vendor/mediaProviders.cjs`, `mediaRemote.cjs`, re-copied
with `python server/src/apps/vendor.py <functions/src>`). Imported files go to the VPS file store
(`accounts/<a>/media/<folder>/...`), `stored_files` and `media_files` like an upload (source `stock`, `url`, `drive`,
`canva`, `ai`; attribution / `imported_from` / `drive_file_id` / `canva_design_id` / `ai` in `extra`).

Env vars per provider (`/etc/nirantar/api.env`; restart the api container after a change). A source with a missing
value reports `configured: false` and the missing names in `status`, so the page shows the same "not set up"
explanation as before, and every call of that source answers 412 `failed-precondition`.

| Source | Provider | Env vars |
| --- | --- | --- |
| Stock images | Pexels | `PEXELS_API_KEY` |
| AI images | OpenAI Images API | `OPENAI_API_KEY`; optional `MEDIA_AI_IMAGE_MODEL` (default `gpt-image-1`, `dall-e-3` works too). Metered as `ai_image` (prepaid from the wallet, released when no image is stored; `BILLING_METERING=off` switches metering off) |
| Google Drive | Google OAuth + Picker | `GOOGLE_OAUTH_CLIENT_ID`, `GOOGLE_OAUTH_CLIENT_SECRET` (the Gmail client), `GOOGLE_PICKER_API_KEY` (or saved in Platform Settings), `CREDENTIALS_KEY` (tokens sealed), `MEDIA_OAUTH_REDIRECT_URI` (default `PUBLIC_API_URL` + `/hooks/media/callback`) |
| Canva | Canva Connect | `CANVA_CLIENT_ID`, `CANVA_CLIENT_SECRET` (or both saved in Platform Settings), `CREDENTIALS_KEY`, `MEDIA_OAUTH_REDIRECT_URI` |
| Import by URL, "used in" | none | nothing to set |

* Permissions as on Firebase: reads (`status`, `usage`, `stock_search`, `download_link`, `used_in`) for members of the
  sub-account; imports, AI images and connecting need Media write (`general` create), the Media Storage module in the
  plan and an account that is not paused; `*_disconnect` only touches the caller's own connection; `platform_apps` /
  `platform_apps_save` are for platform admins. Rate limits per sub-account and minute as on Firebase (search 60,
  imports 30, Canva list 60, AI 10, "used in" 20).
* Import by URL: only public http(s) addresses. Every address the name resolves to must be public (private, loopback,
  link-local, CGNAT, metadata `169.254.169.254` / `metadata.google.internal`, IPv4-mapped / NAT64 / 6to4 forms are
  refused), the connection is pinned to the checked address (no DNS rebinding), each redirect is checked again (at most
  3), 100 MB cap from `Content-Length` and while downloading, 45 s timeout. HTML pages, types Media Storage does not
  keep and contents that do not match their type are refused; the per-type limit and the plan's storage limit apply.
* Google Drive / Canva: one connection per person and sub-account (`media_connections`, tokens sealed with
  `CREDENTIALS_KEY`; migration `999zc_media_library.sql`); the consent popup reports back with `postMessage` to the
  app's own origin. Firestore `MediaConnection` records are not copied: people connect Drive / Canva once again.
* "Used in" searches every column of the sub-account's e-mail templates, campaigns, sites and site pages, forms,
  courses / modules / lessons, offers, workflows, document templates, documents, WhatsApp templates, chat widgets and
  social posts for the file's object path (any link form, also old Firebase links), its stored link or its id.
* Replacing a file keeps `POST /v1/accounts/:a/media/files/:id/replace` (the callable's `replace` answers 400 with
  that route).
* Tests: `server/test/media-library.test.js` (fake Pexels / OpenAI / Google / Canva, SSRF refusals, size and type
  limits), `tests/integration/media-storage.integration.mjs` (stock search and import on the page).
