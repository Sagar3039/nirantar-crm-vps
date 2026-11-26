# Backend rebuild — deploy guide

The frontend (`src/`) is untouched — same Cloud Function names, same call
shapes, zero changes needed. `functions/` was rebuilt from scratch:

- **Voice** — Twilio Voice (browser dialer via Access Token + TwiML App)
- **SMS** — Twilio Messaging
- **WhatsApp** — Twilio WhatsApp API (shares the same Twilio account/creds,
  just a different sender number and `whatsapp:` prefix)
- **Email** — Twilio SendGrid (replaces Resend)

Also fixed: `Dialer.jsx` was calling an `invoke` Cloud Function for
in-call hold / blind transfer / hang-up that didn't exist anywhere in the
old `functions/index.js` — those buttons silently did nothing. It's now
implemented in `functions/src/twilioVoice.js` and exported.

> **Call recording** was added later — see [RECORDINGS.md](RECORDINGS.md) for the extra deploy steps
> (`firestore:rules`, `firestore:indexes`) and how it works.
>
> **Deploying the current release?** Follow [Release deploy order](#release-deploy-order-november-2026) at the end
> of this file (indexes → functions → hosting → rules, `TWILIO_WEBHOOK_HOSTS`, Stripe `charge.dispute.created`,
> recordings backfill).

## 1. Install and deploy functions

```bash
cd functions
npm install
firebase deploy --only functions
```

## 2. Set the SendGrid fallback key (optional)

Only needed if you want a default sender before any sub-account configures
their own key in Settings → Email:

```bash
firebase functions:secrets:set SENDGRID_API_KEY
```

## 3. Configure Twilio credentials per sub-account

In-app: **Settings → Phone Integration** for each sub-account, enter:
- Account SID, Auth Token
- API Key SID (`SK...`), API Secret, TwiML App SID (`AP...`) — required for
  the browser dialer
- WhatsApp sender number — a Twilio number enabled for WhatsApp
  (Sandbox for testing, or an approved WhatsApp Business sender for
  production)

## 4. Point Twilio at your deployed URLs

After `firebase deploy`, your hosting rewrites (already in `firebase.json`)
map these paths to the functions above:

| Twilio Console setting | URL |
|---|---|
| TwiML App → Voice Request URL | `https://YOUR_DOMAIN/webhooks/voice-outbound` |
| Phone Number → A Call Comes In | `https://YOUR_DOMAIN/webhooks/voice-inbound` |
| Phone Number → A Message Comes In | `https://YOUR_DOMAIN/webhooks/sms-inbound` |
| WhatsApp Sender → Inbound webhook | `https://YOUR_DOMAIN/webhooks/sms-inbound` (same endpoint — it already branches on the `whatsapp:` prefix) |

## 5. Deploy hosting + rules

```bash
npm run build
firebase deploy --only hosting,firestore:rules
```

`firestore.rules` already denies direct client read/write on
`TwilioCredentials` and `EmailSettings` — only the callable functions can
touch them. No change needed there.

## Notes

- **WhatsApp outside the 24h session window** requires an approved
  message template (Twilio Content API) — a free-text `sendSms` call to a
  `whatsapp:` number will fail with error 63016/63018 if the customer
  hasn't messaged you in the last 24 hours and you're not using a
  template. Twilio WhatsApp sends free-text only; for approved templates
  (proactive outreach, workflows, bulk) switch the sub-account to the
  WhatsApp Business Platform - see "WhatsApp Business Platform (Meta Cloud API)" below.
- Call hold in `twilioVoice.js` uses Twilio's standard "redirect to a hold
  TwiML" pattern since Twilio has no native hold primitive — swap the
  placeholder hold-music URL for your own if you want branded hold music.

## Round 2 — fine-tuning changes

**Backend:**
- `sendSms`/`sendEmail` now create the Activity record server-side (single source of truth) instead of the client writing a duplicate, optimistic copy.
- Real delivery status: `smsStatusCallback` webhook updates each message's Activity from `sent` → `delivered`/`failed`/`undelivered` as Twilio reports it. Point each number's Messaging Status Callback / the WhatsApp sender's status callback isn't required to be set manually — `sendSms` passes it automatically per-send.
- **Every call now logs an Activity**, not just voicemails — outbound and inbound, with final status (`completed`/`no-answer`/`busy`/`failed`/`missed`/`voicemail`) and duration. New `outboundCallStatus` webhook finalizes outbound calls; `voicemailGreeting` now also finalizes inbound calls.
- Inbound-message webhook is deduplicated by `MessageSid` (Twilio retries slow webhooks — this stops double-logged messages). Calls are deduplicated by `CallSid`.
- Basic rate limiting (60/min for SMS and email, 120/min for call-control actions) per sub-account, to fail fast with a clear message instead of quietly hammering Twilio/SendGrid.
- Phone number and email format validation before hitting the provider APIs.
- New `validateSendGridKey` callable — verifies a SendGrid API key actually authenticates, without sending a real email.

**New webhook URLs to add in Twilio Console** (in addition to the ones from round 1):
| Setting | URL |
|---|---|
| (sent automatically by `sendSms`, nothing to configure) | `/webhooks/message-status` |
| TwiML App outbound `<Dial>` action (sent automatically) | `/webhooks/outbound-call-status` |

**Frontend:**
- Conversations: message bubbles now show a real ✓ (sent) / ✓✓ (delivered) / **Failed — tap to retry** state instead of always showing "delivered" the instant send returns.
- Settings → Email: rebranded to SendGrid, added a "Test Connection" button (verifies the key without sending mail), inline from-address validation.
- Settings → Phone Integration: added the missing **WhatsApp Sender Number** field (previously uncomfigurable in the UI despite the backend supporting it), and Voice/WhatsApp configuration status badges.
- Settings → Sub-account phone numbers: fixed a bug where a failed assign/unassign/set-default/country-code call left the button stuck in a permanent loading spinner with no error shown.

## Round 3 — build wave (CRM, conversations, calendars, payments, growth, sites, agency)

Everything below is optional in the sense that **no missing key crashes a page or a function**: each feature shows a
"connect X / add your key" state or degrades (details per row). Deploy order:

```bash
cd functions && npm install && cd ..           # adds stripe@18.5.0 and @anthropic-ai/sdk@1.8.0
npm run build
firebase deploy --only firestore:rules,firestore:indexes,storage,functions,hosting
```

The first deploy of `storage.rules` asks to let the Storage service agent read Firestore (the rules check the caller's
`Users` doc and the `SubAccount` doc with `firestore.get()`): **accept it**, otherwise every upload is refused.

### 1. Secrets and environment variables

Plain env values go in `functions/.env` (or `.env.<project>`); secrets with `firebase functions:secrets:set NAME`.

| Name | Kind | Enables | When missing |
|---|---|---|---|
| `STRIPE_SECRET_KEY` | env (or secret, see note) | Sub-account Payments with real Stripe (Checkout, Connect, refunds) | Payments runs in clearly labelled **Test mode** (Stripe test cards only) |
| `STRIPE_CONNECT_CLIENT_ID` | env | "Connect with Stripe" (Standard Connect OAuth, `ca_...`) | Connect button hidden; only Test mode |
| `STRIPE_WEBHOOK_SECRET` | env | `paymentsStripeWebhook` signature check (`whsec_...` of the **Connect** endpoint) | Webhook answers 503; the return page still confirms Checkout payments |
| `STRIPE_CONNECT_REDIRECT_URI` | env, optional | OAuth redirect | `https://us-central1-<project>.cloudfunctions.net/paymentsStripeOAuthCallback` |
| `PAYMENTS_ALLOWED_ORIGINS` | env, optional | Extra web origins (custom domains) allowed for Checkout / OAuth return | Default list + project hosting domains |
| `BILLING_PROVIDER=stripe` | env, optional | Agency subscription billing through Stripe | Stays `mock` |
| `APP_BASE_URL` | env, optional (comma list) | Links in emails/SMS (appointment manage links, invoices, OAuth return); allows a custom app domain | `https://<project>.web.app` (booking links also accept the page's own origin when it is a project domain or localhost) |
| `APPOINTMENT_LINK_SECRET` | env, optional (>= 16 chars) | HMAC key of `/appointment/:token` links | A random key is generated once and stored in `CalendarSecrets/manage_links`. Changing it invalidates existing links |
| `ANTHROPIC_API_KEY` | **secret** (`defineSecret`) | Conversation AI (auto replies, suggestions, test chat) with `claude-opus-5-5` | AI Agents page shows "Add your Anthropic API key"; the inbound trigger logs and does nothing |
| `SENDGRID_WEBHOOK_PUBLIC_KEY` | env (base64 DER or PEM) | Signature check of the SendGrid Event Webhook (`sendgridEvents`) | Events accepted unsigned, with a logged warning |
| `INBOUND_EMAIL_DOMAIN` | env | `Reply-To: reply+<token>@domain` on outgoing email + inbound parsing (`emailInbound`) | No Reply-To; the webhook answers 200 "not configured" |
| `INBOUND_EMAIL_WEBHOOK_KEY` | env | Required `?key=` on the inbound parse webhook; salts routing tokens | Webhook accepts posts without a key (tokens are still unguessable HMACs) |
| `SITES_IP_SALT` | env, optional | Salt for the IP hash stored on form submissions | Built-in default |
| `VITE_APP_HOSTS` | **web build** env (comma list) | Hostnames that serve the app itself (e.g. `app.example.com`) | `*.web.app`, `*.firebaseapp.com`, localhost and LAN IPs are always app hosts. Any other host first asks `sitesPublic` whether a published site is connected to it, then boots the app - set this to skip that request on your own custom app domain |
| `VITE_SITES_API_BASE` | web build env, optional | Call `sitesPublic` / `submitForm` through Hosting (`https://<app>/api`) instead of `cloudfunctions.net` | Direct function URLs |
| `ZOOM_CLIENT_ID` / `ZOOM_CLIENT_SECRET` | not implemented | - | Zoom shown as "not set up"; Google Meet and Teams work |

Stripe via Secret Manager instead of `.env`: set the secrets, then add
`secrets: ["STRIPE_SECRET_KEY", "STRIPE_WEBHOOK_SECRET", "STRIPE_CONNECT_CLIENT_ID"]` to the six exports in
`functions/src/wave/payments.js` (left out on purpose: binding a secret that does not exist fails the deploy).

### 2. Third-party dashboards

**Stripe (live)**
1. Connect -> Settings -> OAuth: enable OAuth for Standard accounts, add the redirect URI above.
2. Developers -> Webhooks -> Add endpoint, **"Listen to events on Connected accounts"**,
   URL `https://us-central1-<project>.cloudfunctions.net/paymentsStripeWebhook`, events
   `checkout.session.completed`, `checkout.session.async_payment_succeeded`, `invoice.paid`, `invoice.payment_failed`,
   `customer.subscription.updated`, `customer.subscription.deleted`, `charge.refunded`, `charge.dispute.created`, `account.updated`,
   `account.application.deauthorized`. Its signing secret is `STRIPE_WEBHOOK_SECRET`. (The agency `stripeWebhook` +
   `BILLING_WEBHOOK_SECRET` is separate and unchanged.)

**SendGrid**
- *Inbound Parse* (email replies land in Conversations): MX record of `INBOUND_EMAIL_DOMAIN` -> `mx.sendgrid.net`;
  Settings -> Inbound Parse -> URL `https://<app>/webhooks/email-inbound?key=<INBOUND_EMAIL_WEBHOOK_KEY>`;
  leave "POST the raw, full MIME message" **off**.
- *Event Webhook* (opens, clicks, bounces, spam, unsubscribes; campaign A/B winner): Settings -> Mail Settings ->
  Event Webhook, POST URL `https://<app>/webhooks/sendgrid-events` (or the direct `sendgridEvents` function URL),
  events Delivered, Bounced, Dropped, Spam Reports, Unsubscribe, Group Unsubscribe, Opened, Clicked. Enable *Signed
  Event Webhook* and put the verification key in `SENDGRID_WEBHOOK_PUBLIC_KEY`.

**AWS SES email receiving** (email replies land in Conversations): Platform Settings -> Email -> inbound domain sets up the
SNS topic, the S3 bucket and the receipt rule in the platform's AWS account; add the MX record it shows
(`10 inbound-smtp.<region>.amazonaws.com`) on a subdomain used for nothing else. Mail arrives at
`https://<app>/webhooks/ses-inbound` (`sesInbound`). Outgoing email only carries a reply address on that domain once its
MX record points at SES (`functions/src/conversations/inboundDomain.js`).

**Google / Microsoft mailbox sync** (`pollMailboxInbound`, every 5 min): the Gmail connection now also requests
`gmail.readonly` - a **restricted** scope: add it to the OAuth consent screen; production use needs Google
verification (security assessment). Microsoft: add the delegated `Mail.Read` permission to the Azure app. Existing
connections keep sending; inbound sync starts after the user reconnects (My Profile -> Email Synchronization).

### 3. Firebase Auth settings

- **Email link (passwordless) sign-in**: Authentication -> Sign-in method -> Email/Password -> enable "Email link".
  Used by the member portal (`/portal/:accountId`). Add every app / custom domain to *Authorized domains*.
- **TOTP multi-factor**: enable TOTP MFA for the project (Identity Platform; e.g.
  `gcloud identity-platform config update --enable-totp-mfa` or the Admin SDK `projectConfigManager().updateProjectConfig({ multiFactorConfig: { providerConfigs: [{ state: "ENABLED", totpProviderConfig: { adjacentIntervals: 5 } }] } })`).
  Users enrol in Settings -> My Profile; `/login` then asks for the authenticator code after the password / Google step.
- Members of the portal carry the custom claim `member_of`; `ensureUserProfile` never creates a staff profile or an
  agency for them.

### 3b. Who sends account emails (set / reset-password, confirm / change address and member sign-in links, login codes)

A one-time credential **never** goes through a sub-account's or agency's own email account (whoever runs that
account can read what passes through it). `functions/src/lib/credentialMail.js` picks, per email:

| Platform sender configured? | What the person receives | `delivery` returned / recorded |
|---|---|---|
| Yes (Platform Settings -> Email: AWS SES) | Our branded email (agency System Email template, else `functions/src/lib/emailLayout.js`) with a link made by the Admin SDK, sent through the platform's email service with click / open tracking off | `platform_email` (records from before November 2026 say `platform_sendgrid`) |
| No, or the platform send fails | **Firebase Auth's own email** (Identity Toolkit `accounts:sendOobCode`): "Reset your password" for invites / owner setup / Add team member / Forgot password, "Sign in to ..." for member-portal sign-in links. Then, best effort, a branded notice **without any link** through the sub-account's (or agency's) normal sender, telling them to look for that email; skipped when the tenant has no sender | `firebase_auth` |

- With `firebase_auth`, what people see is **Firebase Console -> Authentication -> Templates** (Password reset and
  Email address sign-in): set the sender name, subject, reply-to and the *project public-facing name* there. The links
  land on `https://<project>.web.app/login` (staff) and `<APP_BASE_URL or https://<project>.web.app>/portal/<account>`
  (members): those domains must be in *Authorized domains* (`<project>.web.app` / `.firebaseapp.com` are by default).
  Member sign-in links need "Email link" enabled (section 3).
- The server calls Identity Toolkit with the project's **web API key**: `FIREBASE_WEB_API_KEY` (functions env) when
  set, else `FIREBASE_CONFIG.apiKey`, else - only for the `nirantarcrm` project - the key the web app ships in
  `src/lib/firebase.js`. Requests carry `Referer: https://<project>.firebaseapp.com/`; if that key's restrictions
  still refuse server calls, put an API key the functions may use in `FIREBASE_WEB_API_KEY`. Any other project
  (staging) **must** set `FIREBASE_WEB_API_KEY`.
- **Recommended:** set up the platform's email service so these emails are branded and sent from your own domain instead
  of Firebase's default `noreply@<project>.firebaseapp.com`.
- The browser asks our server (`requestPasswordReset`, `authEmail`); it only uses Firebase's own email itself when the
  server cannot be reached. Where a link lands must be one of the app's own origins (`APP_ORIGIN` / `APP_BASE_URL` /
  the project's hosting domains) and in Firebase's *Authorized domains*.
- **Email sign-in codes** ("Email me a code" on `/login`: `sendOtp` / `verifyOtp` and `/auth/otp/*` with
  `channel: "email"`) go through the platform's email service only: `authConfig.email_code_enabled` is false without one
  and the page does not offer them. `LoginCode/{hash}` keeps a salted hash for 10 minutes (TTL policy on `expires_at`).
  A code never creates an account and never replaces an authenticator app; a login whose address was never confirmed is
  sent to "Forgot password" instead.
- Callables report the channel: `inviteSubAccountStaff` / `resendStaffInvite` / `addTeamMember` /
  `assignSubAccountOwner` return `delivery` (`platform_email` | `firebase_auth` | `tenant` = notice only, for an
  existing login | `null` = nothing sent), and `Users.invite_delivery` records it. A membership grant stores it in
  `MemberAccess.welcome_email.delivery` (`welcome_notice: "sent" | "not_sent"` for the link-free welcome). No temporary
  password is ever emailed; `tempPassword` is only returned to the admin when nothing reached the person.

### 4. Firestore TTL and indexes

- `firestore.indexes.json` declares a TTL policy on `SiteVisit.expires_at` (`fieldOverrides`, `ttl: true`), deployed
  with `firestore:indexes`. If your CLI version ignores it: Console -> Firestore -> TTL -> collection `SiteVisit`,
  field `expires_at`. Without it the small dedupe markers just accumulate. The same for `LoginCode.expires_at`.
- New composite indexes (ScheduledMessage, Appointment, FormSubmission, memberships, AuditLog, UrlRedirect, PayCoupon,
  Activity by type) are in `firestore.indexes.json`. Every query that uses one falls back to a slower path until the
  index finishes building.

### 5. Hosting rewrites added

`/webhooks/email-inbound` -> `emailInbound`, `/webhooks/ses-inbound` -> `sesInbound` (us-west1), `/webhooks/sendgrid-events` -> `sendgridEvents`,
`/api/sitesPublic/**` -> `sitesPublic`, `/api/submitForm` -> `submitForm`, `/api/**` -> `api` (public REST API,
`/api/v1/contacts` ...). The SPA catch-all stays last.

### 6. Custom domains for funnels / websites

1. The customer adds the DNS records the site editor shows (CNAME `<sub>` -> `<project>.web.app`, or A `@` ->
   `199.36.158.100` for an apex), and publishes: `SiteDomain/{hostname}` is created with `verified: false`.
2. Add the domain in Firebase Hosting (Console -> Hosting -> Add custom domain, or the Hosting REST API
   `projects.sites.customDomains.create`). Send the customer the TXT ownership record Hosting asks for.
3. When Hosting shows the domain connected and the certificate active, a platform admin sets
   `SiteDomain/{hostname}.verified = true` (the rules allow exactly that field change). Until then the editor shows
   "Waiting for setup" and `sitesPublic` refuses to serve the host.
4. Visitors to `https://www.customer.com/` now get the published site: `src/main.jsx` sees an unknown host, asks
   `sitesPublic` for it and renders the site without loading the app.
5. Scale: Hosting limits custom domains per site. For many customers, put an external HTTPS load balancer with
   Certificate Manager (or a SaaS custom-hostname product) in front; the `SiteDomain` lookup stays the same.

### 7. Maintenance mode

Platform Settings -> maintenance mode now (a) makes `ensureUserProfile` / OTP sign-in refuse everyone except platform
admins (they are signed out with the configured message), and (b) blocks **browser** writes in `firestore.rules` for
everyone except platform admins. Cloud Functions (Admin SDK) keep working, so webhooks and scheduled jobs continue.
"Allow self registration = off" refuses new agencies from password, Google and phone sign-up.

## Function regions (Cloud Run CPU quota)

The project's Cloud Run "Total CPU allocation" quota is 20 vCPU **per region** (Google declined an increase in
Nov 2026: not enough usage history - retry later via IAM & Admin -> Quotas, quota `CpuAllocPerProjectRegion`).
To fit, functions are split across two regions:

- `us-central1` (79): every `onRequest` endpoint (Twilio/SendGrid/Stripe webhooks, OAuth callbacks, hosting
  rewrites, public forms/sites/API), every Firestore trigger, and the hot callables.
- `us-east1` (98): the other callables and all scheduled jobs. The list lives in
  `functions/src/functionRegions.json`; `functions/index.js` applies it and `src/lib/callable.js` routes the
  web app's `httpsCallable` calls by the same list.

Moving a callable between regions: add it to the list with `"_transition": true`, deploy those functions (they
then exist in both regions), deploy hosting, set `_transition` to false and deploy them again (deletes the old
copies). Deploy functions in batches of about 10 (`--only functions:a,functions:b,...`); a full deploy of 177
functions hits Google's API rate limits.

## Release deploy order (November 2026)

Deploy in this order. Each step only adds things the next one relies on, so the app keeps working in between.

```bash
# 1. Indexes first: they take minutes to build, and the new functions' queries need them.
firebase deploy --only firestore:indexes

# 2. Functions, in batches of about 10 (see "Function regions" above; pause between batches).
#    Put the voice/recording functions in ONE batch - the call webhooks stamp `recording_notice` on the call and
#    `invoke` (startRecording) checks it, so they must change together:
firebase deploy --only functions:voiceOutbound,functions:voiceInbound,functions:outboundCallStatus,functions:voicemailGreeting,functions:voicemailRecorded,functions:recordingStatus,functions:recordingNotice,functions:invoke,functions:lifecycleTick
#    ...then the remaining changed functions in further batches.

# 3. Hosting: the web app that calls the new functions / parameters.
npm run build
firebase deploy --only hosting

# 4. Rules last: they refuse browser writes that the new functions now do for the app, so the new web app (3)
#    must be live first or the previous build's direct writes start failing.
firebase deploy --only firestore:rules
```

### `TWILIO_WEBHOOK_HOSTS` (functions env)

Every Twilio webhook checks Twilio's signature against the URL Twilio called. Only our own hosts are tried: the
Cloud Functions URL (`<region>-<project>.cloudfunctions.net`), `<project>.web.app`, `<project>.firebaseapp.com`
and the hosts in `APP_BASE_URL`. If a Twilio Console URL (TwiML App, phone number, WhatsApp sender, status
callback) uses **any other domain** - e.g. `https://app.example.com/webhooks/voice-inbound` - list it, or every
request from Twilio is answered **403** (calls fail, messages are not logged):

```bash
# functions/.env (comma list, host names or URLs)
TWILIO_WEBHOOK_HOSTS=app.example.com,crm.example.org
```

Redeploy the Twilio webhook functions after changing it. Pointing Twilio at the direct Cloud Functions URLs needs no
entry.

### Stripe: `charge.dispute.created`

`paymentsStripeWebhook` now ends membership access bought with a payment that is disputed (chargeback). Stripe
only sends events an endpoint subscribes to: in Developers -> Webhooks, edit the existing **Connected accounts**
endpoint and add `charge.dispute.created` (already in the event list in Round 3 above; endpoints created before
this release don't have it).

### Call recording changes

- The "this call may be recorded" announcement now plays only when it is on **and** the sub-account records calls
  (Auto-record not Off). Sub-accounts with recording Off hear nothing, as before the recording release, and their
  outbound calls no longer go through `recordingNotice`. An agent can still press Record on their calls (the dialer
  reminds them to tell the other person).
- Deleting a sub-account deletes its call audio at Twilio first. Recordings whose audio could not be deleted yet
  keep the sub-account (still "pending deletion"), their records and its Twilio credentials until a later daily
  `lifecycleTick` finishes them (BillingEvent `sub_account.purge_pending`). After 30 days of failures the rest is
  given up and logged as `sub_account.recording_audio_abandoned` with the Twilio account SID(s) to clean up by hand.

### Recordings backfill (once, after step 2)

Cleans Twilio media URLs out of old voicemail Activity descriptions and adds `phone_keys` to old `CallRecording`
docs. Dry run first, then `--apply`; safe to re-run:

```bash
cd functions
FIRESTORE_TOKEN="$(gcloud auth print-access-token)" node scripts/recordingsBackfill.js --project=nirantarcrm
FIRESTORE_TOKEN="$(gcloud auth print-access-token)" node scripts/recordingsBackfill.js --project=nirantarcrm --apply
```

It does **not** stamp `twilio_account_sid` on old recordings unless you add `--stamp-account-sid`: it can only
stamp the Twilio account a sub-account uses now, which is wrong for one that switched accounts (playback and deletion
would then ask the wrong account and treat its 404 as "gone"). Only use it if no sub-account ever changed its Twilio
account.

### Calendar time zones left on the old New York default (once, after the calendars sweep is live)

Schedules saved before 2026-11-21 (Settings > Calendars > Availability) and calendars' custom hours saved before the
2026-11-22 calendars sweep could carry `GMT-05:00 America/New_York (EST)` only because it was the pre-filled default
(the calendar editor even fell back to it for browsers reporting `Asia/Calcutta`). For an Indian business that offers
8 AM-5 PM as 6:30 PM-3:30 AM IST. New schedules no longer get it; the existing ones need this one-off repair.
Deploy functions + hosting from the sweep first (the app shows a notice on every repaired schedule and calendar),
then dry run, read the list, and apply:

### Contact "Last Activity" (backfill once, after step 2)

The Contacts tables (sub-account and agency), their "Recent activity" sort and the smart-list "Last Activity"
condition now read one field, `Contact.last_activity_at` (+ `last_activity_type`), kept by the server
(`functions/src/lib/lastActivity.js`): messages in and out on every channel, calls, voicemails, notes and tasks a
person adds, bookings, form submissions, lead ads, deals created / moved / won / lost, payments, e-sign documents and
contact files. Not counted: "Contact created", profile edits, opt-in / opt-out logs, email opens / clicks / bounces,
trigger-link clicks, workflow-made notes and tasks, imports. No new function and no new index: the existing
`automationOnActivityWrite`, `automationOnAppointmentWrite`, `automationOnDealWrite`, `automationOnPayTransaction`,
`automationOnPayInvoice` triggers and the form / website-chat / lead-ad / documents functions do it, so deploy the
whole functions codebase of this release (in batches, as above).

Then fill the history (contacts from before this release otherwise show their old `last_activity` / `last_contacted`
values, or "—"). Dry run first, then `--apply`; per sub-account or all; safe to re-run and to run while the app is
live (it only ever moves a contact's time forward, one transaction per contact):

```bash
cd functions
gcloud auth application-default login
GOOGLE_CLOUD_PROJECT=nirantarcrm node scripts/repairCalendarTimezones.js            # dry run: what would change and why not
GOOGLE_CLOUD_PROJECT=nirantarcrm node scripts/repairCalendarTimezones.js --apply    # repair
```

It only changes a schedule / calendar whose zone is **exactly** that old default label, in a sub-account that is in
India (time zone IST, or no time zone and country India / dialling code +91; a sub-account set to any other zone is
never touched), that nobody confirmed in the app (`timezone_confirmed`) and that was last saved before the default
changed (`--schedules-before=<ISO>`, default 2026-11-21T09:54:26Z; `--calendars-before=<ISO>`, default now). Each
repair sets the zone to IST and stamps `timezone_repair { from, to, at, by }`; the app then tells the account "we
changed this time zone ... because New York was an old default" (Availability: with a one-click Switch Back;
calendar custom hours: next to the zone picker), and saving records the choice. To undo the whole run for schedules nobody touched since: `--revert` (dry run) then `--revert --apply`.
Safe to re-run. No new index or rules change is needed.

GOOGLE_CLOUD_PROJECT=nirantarcrm node scripts/backfillLastActivity.js                      # dry run, every sub-account
GOOGLE_CLOUD_PROJECT=nirantarcrm node scripts/backfillLastActivity.js --account=<subAccountId> --verbose
GOOGLE_CLOUD_PROJECT=nirantarcrm node scripts/backfillLastActivity.js --apply              # write, every sub-account
GOOGLE_CLOUD_PROJECT=nirantarcrm node scripts/backfillLastActivity.js --apply --account=<subAccountId>
```

`firestore.rules` (step 4) now refuses browser writes of `last_activity_at` / `last_activity_type` (create, or any
change on update). The new web app never sends them; a tab still running the previous build can fail to save an
agency-Contacts edit of a contact that had new activity after the form was opened (reload fixes it).

### Contact custom fields written by older CSV imports (repair once, after the hosting release)

Imports before 2026-11-23 wrote mapped custom fields as top-level contact keys (`industry`, `notes`, `company_size`,
... plus Opportunity / Business keys like `deal_value`, `close_date`), kept "Upload CSV Directly" columns under their
header (`custom_fields["Lead Budget"]`) and stored values as typed ("15/08/1988", "₹1,50,000", "Yes"). The contact page,
smart lists and merge tags read `custom_fields[<CustomField id>]` in the field's type, so those values look missing.
The fix is in the web app (hosting); no rule or index change. `functions/src/lib/bulkActionRecord.js` only adds "N with
values left out" to the import's audit-log sentence, so the functions can go out with the next regular deploy. Then,
per sub-account (dry run first; it prints contact ids and field names, never values):

```bash
cd functions
gcloud auth application-default login
GOOGLE_CLOUD_PROJECT=nirantarcrm node scripts/repairImportedCustomFields.js --account=nRfdfjqM3WvMGV0DmONY --verbose   # dry run
GOOGLE_CLOUD_PROJECT=nirantarcrm node scripts/repairImportedCustomFields.js --account=nRfdfjqM3WvMGV0DmONY --apply
```

It types values already under a field id, moves values saved under a field's name to its id, copies old top-level
keys into the matching contact custom field when that is empty (only on contacts an import created or updated), and
writes `date_of_birth` as YYYY-MM-DD. Short dates are read day first (`--date-order=mdy` for month first). Optional:
`--remove-moved` deletes the copied top-level keys (never `industry`, `company_size`, `annual_revenue`, `notes`,
`designation`, `contact_type`: some screens still read them), `--remove-stray` deletes Opportunity / Business keys no
contact screen reads. Values that don't fit their field are listed and left alone. Writes are stamped as system
writes, so no "Contact changed" workflow fires. Safe to re-run.

### Error reports and uptime check

Two new public HTTP functions in us-central1 (`functions/src/observability.js`). Deploy them before hosting, because
the new web app starts calling them as soon as it is live:

```bash
firebase deploy --only functions:reportClientError,functions:systemHealth
```

- **`reportClientError`**: the web app posts uncaught browser errors here. Each one becomes a single log line that
  Google Cloud **Error Reporting** groups under the service `web-client` (version = the web build id). Open
  Console → Error Reporting and turn on notifications there to be told about new errors. Nothing is stored in
  Firestore. It only accepts requests from our own web origins: the Firebase Hosting domains plus every origin in
  `APP_BASE_URL` (functions env, comma-separated). If the app is also served from a custom domain, that origin has to
  be in `APP_BASE_URL` (and the host in `VITE_APP_HOSTS`), or its reports are refused with 403. It runs on one
  instance on purpose (its rate limits live in memory): do not add it to `HOT_FUNCTIONS`.
- **`systemHealth`** (code: `healthz` in observability.js; the path `/healthz` is reserved by Google's front end): `GET https://us-central1-nirantarcrm.cloudfunctions.net/systemHealth` answers 200 `{"ok":true,...}` or
  503 after one Firestore read. Point an uptime check at it (Cloud Monitoring → Uptime checks: HTTPS, GET, every
  minute, timeout 10 s, alert after 2 failures in a row). The public page `/status` shows the same answer.
- The web build stamps a build id (build time + commit, for example `20261119-1432-695366c`). Set `VITE_BUILD_ID`
  at build time to use your own (letters, digits, `.`, `_`, `-`; at most 40 characters).

### Data rights: export, deletion, legal hold

New functions, all us-west1: `exportAccountData` (changed: now a background job), `accountExportCleanup` (hourly),
`accountDeletion`, `setRecordingLegalHold`. Deploy them together with `lifecycleTick`, `subAccountLifecycle`,
`tenantLockOnSubAccount` and the rules (`firestore:rules`, `storage`), then the hosting build: the previous web build's
"Export Everything" button stops working once the new `exportAccountData` is live (it says "reload this page").

- **Signed download links.** Export zips live in `exports/{subAccountId}/` in the default bucket (closed to browsers
  in `storage.rules`) and are deleted after 24 hours. The download link is a 15-minute V4 signed URL, which needs the
  functions' service account to sign: grant it **Service Account Token Creator** on itself
  (`gcloud iam service-accounts add-iam-policy-binding <sa> --member=serviceAccount:<sa> --role=roles/iam.serviceAccountTokenCreator`).
  Without it the function falls back to a Firebase download-token link (a new token on each download, valid until
  the file is deleted) and logs `signed URL unavailable`.
- **Purges now also delete uploaded files** (`accounts/{subAccountId}/**` and `exports/{subAccountId}/**`) and the
  collections the old purge left behind. A storage failure does not stop a purge: it is logged as the BillingEvent
  `sub_account.files_not_deleted` with the prefixes to clean up by hand.
- **A sub-account waiting to be deleted** now gets a TenantLock marker (its own users are locked out by the rules,
  not only by the app). Existing `pending_deletion` sub-accounts get it on their next write; the daily purge removes
  them anyway.

## Deploying with `scripts/deploy.sh`

One command for a release, in the order above (indexes -> functions -> hosting -> rules), from a clean git tree:

```bash
npm run deploy -- nirantarcrm --dry-run      # the plan and every command, nothing is built or deployed
npm run deploy -- nirantarcrm                # the release
```

- Run it from **Git Bash** on Windows: from PowerShell/cmd, `bash` can resolve to WSL (another Node and Firebase login).
- The first release that includes the warm voice functions (minInstances 1) needs `--force`: firebase-tools refuses a
  higher minimum bill in non-interactive mode and the script would stop at that batch.

- The project is a required argument (an id or a `.firebaserc` alias); there is no default. Steps can be named:
  `npm run deploy -- nirantarcrm functions hosting`. They always run in release order.
- It refuses to start with uncommitted changes (`--allow-dirty` deploys what is on disk) and builds the web app before
  deploying anything, so a broken build stops the release early. It refuses to deploy a web build whose Firebase
  config (`src/lib/firebase.js`) is for another project.
- Functions: the list comes from `functions/index.js` (every exported function, in the region `index.js` gives it).
  Batches of 10 functions of one region, 90 s apart. A failed batch is retried once after 15 minutes; if it fails
  again the script stops and prints what deployed, what failed, what was not attempted, and the command that finishes
  the job (`--functions @<file>`). Ctrl-C is safe while it says "pausing", not during a batch.
- Logs: `.deploy-logs/<project id>/<time>/` (git-ignored), one file per batch. A lock in `.deploy-logs/<project id>/lock`
  stops a second deploy to the same project from starting.
- `--functions a,b` deploys only those; `--together a,b` sends them first, in one batch (the voice/recording set in
  "Release deploy order"); `--from-batch N` resumes a stopped run; `--with-secret NAME` deploys the functions that
  bind a Secret Manager secret (after rotating it).
- `--only-changed` deploys only the functions whose code (the files they `require`, directly or not) differs from the
  last full functions deploy this script recorded on this machine, or from `--since <commit>`. A change to `index.js`,
  `functionRegions.json`, `package.json` / `package-lock.json` or the `functions` block of `firebase.json` deploys
  everything. It cannot see changes to `functions/.env.*` or to secrets: after those, deploy every function that reads
  the value (or all of them).
- `--force` is passed to firebase-tools only when you give it. It is needed once for the warm voice functions below
  (they raise the minimum bill), to delete a function from a region it has left, and on a new project (artifact
  cleanup policy). Without it the CLI refuses, and the script stops with that message instead of retrying.
- Storage rules are deployed with `--non-interactive`, which skips the CLI's check that the Storage service agent may
  read Firestore. On a new project run `npx --yes firebase-tools@14.27.0 deploy --only storage --project <id>` once by
  hand and accept the prompt.

### Warm instances for live calls

`functions/index.js` (`WARM_FUNCTIONS`) keeps one instance running for `voiceInbound`, `voiceOutbound`,
`voicemailGreeting` and `recordingNotice`: Twilio waits on them while a call is being set up, and a cold start there
is silence on the line (Twilio gives up after 15 s). Each costs about $2.70 a month (one idle 256 MiB, 1/6 vCPU
instance at Google's idle rate), about $11 a month for the four, less while the monthly free tier is not used up
elsewhere. Together they hold about 0.7 vCPU of the us-central1 Cloud Run CPU quota.

To switch them off, add `WARM_INSTANCES=0` to `functions/.env.<project id>` (a shell variable does not reach the
CLI's code analysis; the dotenv file does) and redeploy the four functions:
`npm run deploy -- nirantarcrm functions --functions voiceInbound,voiceOutbound,voicemailGreeting,recordingNotice`.
Remove the line and redeploy them with `--force` to switch them back on. The first deploy after this change also
needs `--force`.

## Staging project: what the owner does to create one

Every deploy goes to `nirantarcrm`, the live project. A second Firebase project needs a billing account, so only the
owner can create it. The rest is ready: `scripts/deploy.sh` takes the project as an argument, and the functions take
their project from the runtime (`GCLOUD_PROJECT`). The steps use `nirantarcrm-staging`; any free id works.

1. **Create the project.** Firebase console -> Add project -> `nirantarcrm-staging`. Upgrade it to Blaze (Cloud
   Functions v2 needs it) and add a budget alert (Billing -> Budgets & alerts).
2. **Firestore**: Build -> Firestore Database -> Create database, Native mode, in the same location as production
   (shown by `npx --yes firebase-tools@14.27.0 firestore:databases:get "(default)" --project nirantarcrm`).
   **Storage**: Build -> Storage -> Get started (default bucket).
3. **Auth**: Build -> Authentication -> Sign-in method: Email/Password (with "Email link"), Google and Phone, as in
   production (section 3 above).
4. **Web app config**: Project settings -> Your apps -> Add app (Web). Keep the config values for step 8.
5. **Alias**: add it to `.firebaserc` by hand and commit it (`firebase use --add` would also switch the directory's
   active project):
   ```json
   { "projects": { "default": "nirantarcrm", "staging": "nirantarcrm-staging" } }
   ```
6. **Secrets.** A deploy fails while a secret that functions bind does not exist. New values, never production's:
   ```bash
   for s in MAILBOX_TOKEN_ENCRYPTION_KEY GOOGLE_OAUTH_CLIENT_ID GOOGLE_OAUTH_CLIENT_SECRET MICROSOFT_OAUTH_CLIENT_SECRET; do
     npx --yes firebase-tools@14.27.0 functions:secrets:set "$s" --project nirantarcrm-staging
   done
   ```
   `MAILBOX_TOKEN_ENCRYPTION_KEY` is any random string of 16 or more characters. The OAuth values may be a staging
   OAuth client or placeholders (then only mailbox and calendar connections fail on staging).
7. **`functions/.env.nirantarcrm-staging`** (git-ignored, read at deploy time). Values that must differ from production:

   | Name | Staging value | Why |
   |---|---|---|
   | `APP_BASE_URL` | `https://nirantarcrm-staging.web.app` | links in emails/SMS; `billing/payments.js` falls back to the production URL |
   | `APP_ORIGIN` | `https://nirantarcrm-staging.web.app` | canonical links of published sites; `sites/api.js` defaults to production |
   | `APP_ALLOWED_ORIGINS` | `https://nirantarcrm-staging.web.app,https://nirantarcrm-staging.firebaseapp.com` | mailbox OAuth return; `mailbox.js` allows only the production origins by default |
   | `FIREBASE_WEB_API_KEY` | the staging web API key (step 4) | credential emails through Firebase Auth (section 3b) |
   | `STRIPE_SECRET_KEY`, `STRIPE_CONNECT_CLIENT_ID`, `STRIPE_WEBHOOK_SECRET`, `BILLING_WEBHOOK_SECRET` | test-mode values from staging endpoints (step 9) | no live money on staging |
   | `BILLING_PROVIDER` | `mock` (or `stripe` with test keys) | |
   | `TWILIO_ACCOUNT_SID`, `TWILIO_AUTH_TOKEN`, `TWILIO_VERIFY_SERVICE_SID` | a separate Twilio account or subaccount | OTP sign-in |
   | `SENDGRID_API_KEY`, `PLATFORM_FROM_EMAIL` | a separate restricted key, or unset | |
   | `INBOUND_EMAIL_DOMAIN`, `INBOUND_EMAIL_WEBHOOK_KEY` | another subdomain, or unset | one Inbound Parse URL per domain |
   | `SENDGRID_WEBHOOK_PUBLIC_KEY` | unset unless you add a staging event webhook | unsigned events are refused (403) |
   | `ANTHROPIC_API_KEY`, `APPOINTMENT_LINK_SECRET`, `SITES_IP_SALT`, `CHAT_IP_SALT` | own values, or unset | |
   | `WARM_INSTANCES` | `0` | no warm voice functions to pay for on staging |
8. **Web build.** The web config is still hard-coded in `src/lib/firebase.js` (and `public/widget/frame.js`). Until it
   is read from the build environment, build staging with a local, uncommitted edit of `firebaseConfig` in
   `src/lib/firebase.js` (the values from step 4) and these build variables (shell or `.env.local`):
   `VITE_SITES_API_BASE=https://nirantarcrm-staging.web.app/api`,
   `VITE_DOCUMENTS_API_BASE=https://us-west1-nirantarcrm-staging.cloudfunctions.net/documentsPublic`,
   `VITE_APP_ORIGIN=https://nirantarcrm-staging.web.app`. A staging build still points at production for: the chat
   widget API (`chatWidgetModel.js`, `public/widget/*`), error reports and the health check
   (`src/lib/errorReporting.js`, so `/status` shows production), SEO canonical URLs (`src/lib/seo.js`) and the CNAME
   target shown in the site editor (`SiteEditor.jsx`). Revert the edit after deploying.
9. **Third parties, staging only.**
   - Twilio: a separate account (or subaccount) with its own numbers. Saving Twilio credentials in Settings -> Phone
     Integration and assigning numbers rewrite each number's voice/SMS URLs to the project they are saved in:
     **connecting a production number to staging moves its calls and texts to staging.**
   - Stripe, test mode: Connect OAuth redirect
     `https://us-central1-nirantarcrm-staging.cloudfunctions.net/paymentsStripeOAuthCallback`; webhooks to
     `.../paymentsStripeWebhook` (Connected accounts) and `.../stripeWebhook`, events as in the launch checklist below.
   - Google / Microsoft OAuth (optional): redirect URIs
     `https://us-central1-nirantarcrm-staging.cloudfunctions.net/mailboxOAuthCallback` and `.../calendarOAuthCallback`.
10. **Deploy.**
    ```bash
    npm run deploy -- staging --dry-run
    npx --yes firebase-tools@14.27.0 deploy --only storage --project nirantarcrm-staging   # once: accept the IAM prompt
    npm run deploy -- staging --force --allow-dirty    # first deploy: --force for the cleanup policy, dirty for step 8
    ```
11. **First sign-in.** Sign up on `https://nirantarcrm-staging.web.app`; the first account can make itself platform
    admin (`bootstrapFirstAdmin` only works while there is none).

## Launch checklist: what only the owner can do

- [ ] **Stripe live.** Live-mode `STRIPE_SECRET_KEY=sk_live_...` and `STRIPE_CONNECT_CLIENT_ID=ca_...` (Connect ->
      Settings -> OAuth, Standard accounts, redirect URI
      `https://us-central1-nirantarcrm.cloudfunctions.net/paymentsStripeOAuthCallback`). A **Connected accounts** webhook
      to `https://us-central1-nirantarcrm.cloudfunctions.net/paymentsStripeWebhook` with the events in Round 3, section 2
      (secret: `STRIPE_WEBHOOK_SECRET`). An account webhook to `https://us-central1-nirantarcrm.cloudfunctions.net/stripeWebhook`
      for agency billing with `invoice.payment_succeeded`, `invoice.payment_failed`, `customer.subscription.deleted`,
      `charge.dispute.created` (secret: `BILLING_WEBHOOK_SECRET`; without it the endpoint answers 503). Then
      `BILLING_PROVIDER=stripe`. If Stripe is misconfigured, billing falls back to the mock provider and logs
      `BILLING_PROVIDER=stripe but Stripe is not configured`: check the logs after deploying. Env changes reach a function
      only when it is redeployed, so deploy all functions afterwards.
- [ ] **Platform email sender.** SendGrid with an **authenticated domain** (Settings -> Sender Authentication: the
      CNAME records it gives cover SPF and DKIM; add a DMARC TXT record at `_dmarc.<domain>`, start with `p=none`).
      Then `SENDGRID_API_KEY` and `PLATFORM_FROM_EMAIL` in the functions env, or the platform Email Settings as a platform
      admin (section 3b). Signed Event Webhook and `SENDGRID_WEBHOOK_PUBLIC_KEY`: the code refuses unsigned events (403)
      unless `SENDGRID_EVENTS_ALLOW_UNSIGNED=true` (the env table in Round 3 is out of date on this).
- [ ] **Custom domain.** Buy it; Hosting -> Add custom domain (DNS records, certificate). Then: Authentication ->
      Settings -> Authorized domains; functions env `APP_BASE_URL=https://<domain>` (links in messages; also accepted as
      our origin by payments, chat widget and error reports), `APP_ORIGIN`, `APP_ALLOWED_ORIGINS` (mailbox OAuth return)
      and `PAYMENTS_ALLOWED_ORIGINS` (Checkout and Connect return); web build `VITE_APP_HOSTS=<domain>`;
      `TWILIO_WEBHOOK_HOSTS` only if a Twilio URL is changed to the domain (the app configures Twilio with the direct
      `cloudfunctions.net` URLs). OAuth redirect URIs (Google, Microsoft, Stripe Connect, Meta) are the direct function
      URLs by default and do not change; if you route them through the domain (`MAILBOX_OAUTH_REDIRECT_URI`,
      `CALENDAR_OAUTH_REDIRECT_URI`, `STRIPE_CONNECT_REDIRECT_URI`, `META_OAUTH_REDIRECT_URI`), register the new URIs
      with each provider. Google's OAuth consent screen (authorized domain, home page, privacy link) should use the
      domain. Canonical URLs and the sitemap still say `nirantarcrm.web.app`: `src/lib/seo.js` (`SITE_ORIGIN`),
      `public/robots.txt`, `public/sitemap.xml`, `public/llms.txt`. Firebase Auth email templates: action URL and sender.
- [ ] **A2P 10DLC.** US long-code SMS needs a registered brand and campaign (Twilio Console -> Messaging -> Regulatory
      Compliance) in each Twilio account that sends it. The app sends through each sub-account's own Twilio
      credentials, so customers register their accounts; register the platform's own account if it sends from a long
      code. Toll-free numbers need toll-free verification instead.
- [ ] **Legal.** A lawyer reviews `/terms`, `/privacy` and a data processing agreement (DPA).
- [ ] **Budget alert.** Billing -> Budgets & alerts -> project `nirantarcrm`, alerts at 50 / 90 / 100 %.
- [ ] **Cloud Run CPU quota.** The bottleneck is `CpuAllocPerProjectRegion` of `run.googleapis.com` ("Total CPU
      allocation, per project per region"): 20 vCPU in each of us-central1, us-east1 and us-west1. Deploy logs fail with
      "Quota exceeded for total allowable CPU per project per region", and us-east1 holds about half of all functions.
      Request it in IAM & Admin -> Quotas & System Limits: filter "Total CPU allocation, per project per region", pick
      us-east1 (then us-central1), Edit quota, for example 40, with a one-line justification. Or:
      `gcloud beta quotas preferences create --project=nirantarcrm --service=run.googleapis.com --quota-id=CpuAllocPerProjectRegion --dimensions=region=us-east1 --preferred-value=40 --justification="Cloud Functions deploys"`.
      The Cloud Quotas API reports the increase as ineligible (`NOT_ENOUGH_USAGE_HISTORY`) and a request for 25 vCPU in
      us-central1 was not granted: retry after a few weeks of billed usage, or through Google Cloud support. Until then,
      deploy in batches with `scripts/deploy.sh`.
- [ ] **Identity Platform upgrade** (Authentication -> Settings) for TOTP MFA and an enforced password policy.
- [ ] **Google OAuth verification** of the restricted `gmail.readonly` scope, if mailbox sync is offered.
- [ ] **Staging project** (section above).

## App Check (shipped off)

Nothing is required today: no site key in the build means the web app never starts App Check, and callables accept
requests without a token. Code: `src/lib/appCheck.js` + `src/lib/appCheckConfig.js` (both Firebase apps: the main one
and the member portal's `member-portal` app) and `functions/src/lib/appCheck.js` (one switch in `functions/index.js`).
onRequest functions (Twilio / Stripe / SendGrid webhooks, OAuth callbacks, `api`, `sitesPublic`, `submitForm`,
`chatWidgetApi`, `documentsPublic`, tracking) never check App Check. Firestore, Storage and Auth enforcement (Firebase
console -> App Check -> APIs) is a separate switch: leave it off, `public/widget/frame.js` (chat widget on customers'
sites) signs in to Auth and Firestore without App Check.

1. **Key.** Google Cloud console -> Security -> reCAPTCHA -> Create key (Website, score-based), domains:
   `nirantarcrm.web.app`, `nirantarcrm.firebaseapp.com` and every host in `VITE_APP_HOSTS`. Firebase console -> App
   Check -> Apps -> the web app -> reCAPTCHA Enterprise -> paste the site key (enables the API). A reCAPTCHA v3 key
   also works: register it there with its secret and build with `VITE_APPCHECK_PROVIDER=recaptcha-v3`.
2. **Build and deploy hosting** with `VITE_APPCHECK_SITE_KEY=<site key>` (in `.env.production` or the deploy shell).
   Browsers now send tokens; nothing is enforced yet. Customer custom domains are skipped by default (reCAPTCHA would
   show an error badge on a domain the key does not list); see step 4 for what that means.
3. **Monitor for at least a week** (tabs opened before the deploy keep running the old build until reloaded). Every
   callable request already logs its token check. Logs Explorer, severity DEBUG and above:
   `labels."firebase-log-type"="callable-request-verification"`, and compare
   `jsonPayload.verifications.app="VALID"` with `"MISSING"` / `"INVALID"`. Find who is still missing
   (`resource.labels.function_name` / `service_name`) before going on.
4. **Enforce.** In `functions/.env.nirantarcrm` (not `functions/.env`, so emulator `demo-*` projects stay open) set
   `APPCHECK_ENFORCE=true`, then redeploy the functions (in batches, as usual). Callables without a valid token then
   answer `unauthenticated`. To keep chosen callables open, add `APPCHECK_EXEMPT=<name>,<name>`. If published sites on
   customers' own domains use a calendar block (it opens `/book/...` on that domain), either exempt
   `getPublicBookingCalendar,getPublicBookingAvailability,createPublicBooking` or use a key with domain verification
   off and build with `VITE_APPCHECK_CUSTOM_DOMAINS=true`. Roll back: `APPCHECK_ENFORCE=false`, redeploy.
5. **Local development** against the live project: `VITE_APPCHECK_SITE_KEY=<key>` and
   `VITE_APPCHECK_DEBUG_TOKEN=true` in `.env.development.local` (never `.env` / `.env.local`: builds read those), run
   `npm run dev`, copy the debug token the browser console prints into App Check -> Apps -> Manage debug tokens, then
   set `VITE_APPCHECK_DEBUG_TOKEN=<that token>`. A debug token mints valid tokens for anyone who has it, so
   `vite build` refuses to run while it is set. Emulator runs (`VITE_USE_FIREBASE_EMULATOR=true`) never start App Check.

## Razorpay

Platform billing (agency subscriptions, add-ons, pause plan, wallet top-ups and auto-recharge, SaaS clients) charges
through the provider chosen by `BILLING_PROVIDER` (`functions/src/billing/providers/registry.js`). Razorpay is the live
rail; Stripe is legacy; the mock is for tests and development. Design: `docs/billing/README.md` and
`docs/billing/TARGET_ARCHITECTURE.md` section 7.

### What a deploy does when nothing is set (today)

- `BILLING_PROVIDER` is unset, so billing keeps the **mock** provider exactly as before (USD, test cards, no money
  moves). New: every instance logs `PAYMENTS ARE NOT LIVE` once, and `billing` `summary` / `catalog` return
  `provider: { name: "mock", live: false, mode: "mock", warning: "..." }` so the app can say payments are not live.
- No Razorpay secret is declared, so the deploy needs nothing new. (firebase-tools checks every declared
  `defineSecret` on deploy and fails a non-interactive deploy if it does not exist; the Razorpay secrets are only
  declared when `BILLING_PROVIDER=razorpay` is in the deploy-time `functions/.env.<project>`.)
- One new function, `razorpayWebhook` (HTTP, us-central1, public). Until Razorpay is configured it answers 503.
- `billingTick` now runs with `timeoutSeconds: 540`, 512 MiB, one instance, and pages through every account (the old
  500-per-status cap is gone). It stops after about 8 minutes and resumes from `BillingConfig/tick_state` next run.
- Every charge now writes a pending `BillingInvoice` (deterministic id) before calling the provider, and the outcome
  is applied once, in a transaction. Money operations on one account hold a lease (`BillingLock/{account}`).
- Auto-recharge failures back off (10 min, 1 h, 6 h, 24 h) and switch auto-recharge off after 4 failures in a row
  (before: retried every 10 minutes forever). Refunds of wallet top-ups take the money back out of the wallet.
- Firestore rules: two explicit deny-all lines (`BillingProviderOrder`, `BillingLock`); both already fell under the
  catch-all deny, so deploying the rules is optional.
- Optional, stricter now: `BILLING_STRICT=true` makes production refuse to run without an explicit `BILLING_PROVIDER`;
  `BILLING_PROVIDER=mock` (explicit) in production accepts only published test card numbers.

### Go live in Razorpay **test mode**

1. **Razorpay dashboard (Test Mode):** Account & Settings -> API Keys -> Generate Test Key. Note the Key Id
   (`rzp_test_...`) and the Key Secret. Ask Razorpay support to enable **Recurring Payments** (cards, UPI AutoPay,
   eMandate) on the account if the dashboard does not show them; turn on automatic capture.
2. **Secrets** (Secret Manager; they must exist before the deploy in step 5):
   ```bash
   firebase functions:secrets:set RAZORPAY_KEY_SECRET --project <project>      # the Key Secret
   firebase functions:secrets:set RAZORPAY_WEBHOOK_SECRET --project <project>  # a long random string, also used in step 4
   ```
3. **Env** in `functions/.env.<project>` (not a shell variable: the deploy reads this file):
   ```
   BILLING_PROVIDER=razorpay
   RAZORPAY_KEY_ID=rzp_test_xxxxxxxxxxxxxx
   BILLING_MERCHANT_NAME=Nirantar CRM        # optional: the name shown in Razorpay Checkout
   ```
4. **Webhook** (Razorpay dashboard -> Account & Settings -> Webhooks -> Add New Webhook; Test Mode asks for the OTP
   `754081`): URL `https://us-central1-<project>.cloudfunctions.net/razorpayWebhook`, Secret = the
   `RAZORPAY_WEBHOOK_SECRET` value, Active events:
   `payment.captured`, `payment.failed`, `order.paid`, `refund.processed`, `refund.failed`,
   `payment.dispute.created`, `payment.dispute.action_required`, `payment.dispute.under_review`,
   `payment.dispute.won`, `payment.dispute.lost`, `payment.dispute.closed`,
   `token.confirmed`, `token.rejected`, `token.cancelled`, `token.paused`.
5. **Prices** (Firestore console, document `BillingConfig/prices`; amounts in paise, usage in micro-rupees per unit).
   Nothing is charged in INR until these exist; missing ones fail with "Prices in INR are not set yet":
   ```
   { INR: { starter: { month, year }, unlimited: { month, year }, agency_pro: { month, year },
            addons: { workflow_premium: { month }, conversation_ai: { month } }, pause: { month },
            wallet: { topup_min, topup_max, recharge_min?, recharge_max?, threshold_min? },
            usage: { sms_outbound, sms_inbound, email, ai_agent, ... } } }
   ```
   Optional `BillingConfig/razorpay`: `{ mandate_max_amount_minor, emandate_max_amount_minor, mandate_expire_years }`
   (defaults: 1,500,000 paise = INR 15,000, the RBI limit for debits without extra authentication; 10 years).
6. **Deploy all functions** (env and secret changes reach a function only when it is redeployed):
   `npm run deploy -- <project> functions`. The Razorpay key secret is bound only to `billing`, `billingTick`,
   `billingUsageSweep` (every 10 minutes: queued usage, roll-ups, auto-recharge retries after a back-off),
   `billingLockMirror` (starts auto-recharges, since send functions cannot charge), `billingReconcile` (reads payments,
   settles stuck invoices), `deleteAgency` (cancels the deleted agency's saved mandates / cards at Razorpay) and
   `razorpayWebhook` (which also gets the webhook secret). After rotating a secret: `npm run deploy -- <project> functions --with-secret RAZORPAY_KEY_SECRET`.
7. **Check:** `billing` `summary` returns `provider: { name: "razorpay", keyId: "rzp_test_...", currency: "INR",
   live: false, mode: "test" }`; Razorpay's webhook page shows 200s. A misconfigured Razorpay (missing key id or
   secret) never falls back to the mock: payments answer "Payments are unavailable right now: ..." and renewals are
   skipped (nobody is pushed into dunning).

Going live later is the same with live keys (`rzp_live_...`, live webhook, live secrets).

### What changes for existing accounts when `BILLING_PROVIDER=razorpay` (owner decision, backlog B17)

Accounts created under the mock are billed in USD with mock cards, which Razorpay cannot charge. They are **not**
charged and **not** put into dunning: their renewals are skipped (logged) and they keep access until migrated. An
account with no wallet balance, no credit and no real payment moves to INR when its admin sets up a Razorpay payment
method; one holding a mock-era wallet balance or credit is refused ("Contact support to move it to INR") until the owner
decides how to migrate it.

### How payments flow (for support)

- Saving a method: `payment_method_setup_start` opens Razorpay Checkout for an INR 1 card / UPI authorisation (INR 0
  for eMandate) with `recurring`; `payment_method_setup_complete` verifies the signature, saves the token / mandate as the
  default method and refunds the INR 1.
- Renewals and auto-recharge are charged with the saved token. Razorpay sends the customer the pre-debit notice and
  debits about 36 hours later, so the invoice stays `pending` and access continues until the `payment.captured` /
  `payment.failed` webhook. A failure enters the usual dunning (grace, retries, lock).
- Above INR 15,000 (or above the mandate's limit) a debit needs the customer: the invoice becomes `requires_action`
  and the customer pays it on-session (`invoice_pay_start` / `invoice_pay_complete`); renewals count it as a failed
  attempt in the meantime.
- Plan changes, add-ons, pause / reactivation and manual top-ups are paid on-session through Checkout
  (`requires_action` + `checkout` in the callable's answer; then `invoice_pay_complete` or `top_up_complete`).

## Billing e-mails and nightly reconciliation (backlog B12, B18)

Code: `functions/src/billing/notices.js` (+ `noticeEmails.js` copy), `reconcile.js`, `billingJobs.js` (the functions).
Tests: `functions/test/billing-notices.test.js`, `billing-reconcile.test.js`. Neither touches the billing engine: they
react to what it writes, and the reconciliation changes money only through `applyPaymentOutcome` (stuck invoices).

**New functions (5):** `billingNoticeOnInvoice` / `billingNoticeOnAccount` / `billingNoticeOnEvent` (Firestore
triggers, us-central1), `billingNoticeTick` (daily 09:00 IST, us-east1), `billingReconcile` (daily 04:00 IST, us-east1,
540 s; it also binds `RAZORPAY_KEY_SECRET` when `BILLING_PROVIDER=razorpay` is in the deploy-time env). Deploy them as
one batch. Rules: two explicit deny-all lines (`BillingNotice`, `BillingReconciliation`); both already fell under the
catch-all deny, so deploying the rules is optional. No new index.

### The e-mails

| E-mail | Sent when | To |
|---|---|---|
| Payment receipt (number, amount in the invoice currency, date, method) | an invoice becomes paid (amount > 0) | payer |
| Payment failed (reason, next retry, grace end, lock date; deletion date once locked) | an automatic attempt fails (renewal, dunning retry, auto-recharge) | payer |
| Approve your payment (INR 15,000 mandate rule / 3-D Secure, link to Pay now) | an automatic attempt needs the customer | payer |
| Free trial ends in 7 / 3 / 1 day(s) (price to be charged, or "add a payment method") | `billingNoticeTick` | payer |
| Subscription canceled / free trial ended (data kept until ...) / account suspended | the account's status changes | payer |
| Account scheduled for deletion / final reminder | `lifecycleTick`'s reminder rows (60 / 30 / 5 days, `agency.deletion_reminder`) | agency owners |
| Wallet balance low / wallet empty (sending paused) | the balance crosses below the auto-recharge threshold (only when auto-recharge is off) or to 0; once per crossing, at most once a day per level | payer |
| Wallet auto-recharge turned off | 4 failures in a row (`wallet.auto_recharge_disabled`) | payer |
| Billing reconciliation findings | `billingReconcile` found something | platform admins |

"Payer": an agency's own billing goes to its agency owners and the account's billing e-mail; a sub-account's (SaaS
client, client wallet) to its admins and billing e-mail (agency owners when it has no admin), **white-labelled**: the
agency's name as sender and in the text, never the platform's (unless the agency has no name). Each e-mail also lands
in the bell (types `payment_*`, `subscription_*`, `account_deletion`: the Payments filter), except where
`lib/notifyEvents.js` already rang it (first failure / lock of a subscription). A client wallet's low-balance and
auto-recharge-off alerts also ring the agency owners' bell.

**Which need the platform sender:** every agency, trial, deletion and reconciliation e-mail goes **only** through the
platform sender (`EmailSettings` `agency_default` with no `agency_id`, or `SENDGRID_API_KEY` + `PLATFORM_FROM_EMAIL`,
section 3b). Sub-account e-mails go through the agency's own Email Settings when it has a SendGrid key and a from
address, else through the platform sender under the agency's name. **Production has no platform sender today**: the
bell entries are written and each e-mail is skipped with one log line
(`[billingNotices] receipt e-mail skipped for agency_x: no platform e-mail sender is configured`); billing is never
blocked. Set the platform sender to turn the e-mails on (nothing else to do). `BILLING_MERCHANT_NAME` is the platform
name printed in agency e-mails (default "Nirantar CRM").

Each notice is sent once: `BillingNotice/{id}` (server-only; kind, account key, counts, no address or amount) is
claimed before sending. Only low-balance alerts are optional: Notifications -> "Low wallet balance" (and the person's
"Email notifications" switch); receipts, failures, trial, cancellation and deletion notices always go.

### The reconciliation report

`billingReconcile` lists the provider's payments and refunds of the last 7 days (pages of 100, 250 ms apart, at most
300 extra payment look-ups, stops at 8 minutes) and compares them with `BillingProviderOrder`, `BillingInvoice` and
`WalletTransaction`. Settings (optional) in `BillingConfig/reconcile`: `{ days: 7, pending_hours: 72 }`. With the mock
provider or Razorpay not configured it only logs `[billingReconcile] skipped: ...` once per instance and writes nothing.

Each run writes `BillingReconciliation/<YYYY-MM-DD>` (IST date; a re-run the same day replaces it): `window`,
`totals` (payments, captured, refunds, invoices checked, look-ups), `counts` per finding type, `by_severity`,
`findings` (first 500: type, check a-e, severity, invoice / payment / order / refund ids, account key, our amount vs
the provider's), `resolved`, `complete` (false: a limit was hit, the next night's overlapping window covers it) and
`alerted`. The platform admins get a bell entry and an e-mail only when there are findings.

| Finding | Meaning | What to do |
|---|---|---|
| `captured_without_invoice` (a) | money captured, no invoice of ours (`unknown_order`: not a billing order) | find the payment in Razorpay; refund it or attach it by hand |
| `captured_invoice_unpaid` (a) | captured, our invoice is open / void | check the webhook log (`BillingWebhookEvent`), then retry the event or refund |
| `duplicate_capture` (a) | a second payment for an invoice already paid | refund the extra payment |
| `paid_without_payment`, `paid_payment_not_captured` (b) | invoice paid, no captured payment behind it | investigate before the next renewal; the invoice may need voiding |
| `amount_mismatch`, `currency_mismatch`, `refund_amount_mismatch` (c) | amounts differ | compare in the Razorpay dashboard |
| `refund_not_recorded`, `refund_not_in_wallet`, `refund_failed_not_recorded`, `refund_unmatched` (d) | refunds not reflected in our records / the wallet | record or correct the refund (wallet adjustment) |
| `stuck_pending` (e) | pending longer than `pending_hours`; `detail` `applied_paid` / `applied_failed` = settled from Razorpay's final state through `applyPaymentOutcome` (BillingEvent rows with `source: "reconcile"`), anything else = still open | only the unresolved ones need a look |
| `setup_not_refunded`, `authorized_not_captured` | an INR 1 card authorisation not refunded; an authorised payment never captured | refund / capture in the Razorpay dashboard |

## India SMS (MSG91 + TRAI DLT)

Indian carriers drop business SMS that is not registered on DLT. A sub-account can now send its SMS through its own
MSG91 account instead of Twilio (Settings → SMS Provider); every SMS then has to match one of its approved DLT
templates (Settings → Compliance → India (DLT)), or it is refused with the reason and never sent through Twilio.
Twilio sub-accounts are unchanged. WhatsApp, calls and login OTP (Twilio Verify) stay on Twilio. Code:
`functions/src/sms/` (routing in `twilioMessaging.deliverSms`), browser copy of the rules `src/lib/smsDlt.js`.

**Deploy:** `smsSettings` (callable), `smsQueueDrain` (every 5 min) and `msg91Webhook` (HTTPS) all go to `us-east1`
(`functionRegions.json`); then hosting, then `firestore.rules` (five new server-only collections: `SmsProviderConfig`,
`DltRegistry`, `DltTemplate`, `SmsQueue`, `SmsMessageLog`). No secrets or env vars: each agency's MSG91 auth key is
saved per sub-account on the server (`SmsProviderConfig`, never readable from the browser). No new indexes.

**What the agency registers, once per business (on one operator's DLT portal: Jio TrueConnect, Vi Vilpower, Airtel,
BSNL or Tata):**
1. The business as a principal entity → the 19-digit **entity (PE) ID**.
2. **Sender headers**: 6 letters for transactional / service SMS (e.g. `NIRNTR`), 6 digits for promotional.
3. Every message as a **content template**, with `{#var#}` where text changes (at most 30 characters each), the right
   **category** (transactional, service implicit, service explicit, promotional) and the headers it may use →
   a **DLT template ID** per template. Export the approved templates as CSV.

**In MSG91:** add the entity ID and headers to the account (DLT settings); create one SMS template per DLT template
(SMS → Templates: the DLT template ID, the sender header, the approved text with `##VAR1##`, `##VAR2##` … in place of
each `{#var#}`, or names of your choice), and note each MSG91 template ID. Copy the **auth key**.

**In Nirantar (sub-account admin):** Settings → SMS Provider → MSG91, paste the auth key, Test Connection, Save.
Settings → Compliance → India (DLT): entity ID + headers, Import CSV (or Add Template), then add each template's MSG91
template ID (and the MSG91 variable names if they are not VAR1, VAR2 …). For delivery status, in MSG91 → SMS → Webhook
(New) create an "On Report Received" webhook with the URL and JSON payload shown on the SMS Provider page.

**How sends behave:** the text (after merge tags) must match an active template word for word (runs of spaces / line
breaks may differ; each `{#var#}` part up to 30 characters); the composers show the matching template or the reason
before you send. Promotional templates only go out 10:00-21:00 IST: outside that they wait in `SmsQueue` (the message
shows "Waiting for 10:00 IST") and `smsQueueDrain` sends them, checking Do Not Disturb, the template and the account
lock again first. Usage is recorded at charge 0 (the agency pays MSG91, billing rule D3). Not built: replies to an
MSG91 long code / virtual number do not reach Conversations (MSG91 does not document its inbound forward format), and
MMS is refused for MSG91 sub-accounts.

## WhatsApp Business Platform (Meta Cloud API)

Code: `functions/src/conversations/whatsapp/*` (+ `whatsapp.js`), `functions/src/automation/actions/whatsappTemplate.js`,
front end `src/components/whatsapp/*`, `src/components/settings/subaccount/WhatsApp*.jsx`,
`src/components/settings/integrations/WhatsAppPlatformSettings.jsx`, `src/lib/whatsapp*.js`.
Tests: `functions/test/whatsapp-cloud.test.js`, `tests/whatsapp-model.test.js`, rules in `tests/rules/firestore.rules.test.mjs`.

Each sub-account chooses in Settings → WhatsApp whether WhatsApp goes through **Twilio** (unchanged, the default) or the
**WhatsApp Business Platform** (its own WhatsApp Business account on Meta's Cloud API). `twilioMessaging.deliverSms`
asks `whatsapp/send.js` first for every `whatsapp:` send, so the inbox, scheduled messages, the "Send WhatsApp" workflow
step, Conversation AI and bulk sends all follow that choice. On Meta, free-form messages are refused outside the
24-hour customer service window (server-enforced from `WhatsAppThread.last_inbound_ms`); approved templates work any
time (inbox "Send template", workflow step "Send WhatsApp template", bulk WhatsApp).

**Billing:** the customer's own WhatsApp Business account pays Meta (the customer adds a payment method in WhatsApp
Manager). Every WhatsApp message is metered with `account: "customer"` (whoPays D3): charge 0, `reason: own_provider`;
wallets are never charged. Sends only wait on the account locks.

### What a deploy adds

- **Two functions** (us-east1, see `functionRegions.json`): `whatsapp` (one callable with ops: status, connect, templates,
  send_template, platform settings) and `whatsappWebhook` (HTTPS, public, max 5 instances; listed in
  `_http_outside_central`). Deploy them in one batch.
- **Secret:** none new. Access tokens (and, for a customer's own Meta app, its App Secret) are AES-256-GCM encrypted with
  the existing `MAILBOX_TOKEN_ENCRYPTION_KEY` secret (`lib/tokenCrypto.js`), which now is also bound to `sendSms`,
  `whatsapp` and `whatsappWebhook` (the workflow, bulk, scheduled-send and Conversation AI functions already bind it).
  Redeploy `sendSms` with the others. Without the key, connecting fails with "the platform's token encryption key
  isn't set up". Rotating the key means every sub-account must reconnect WhatsApp (as for mailboxes).
- **Firestore rules:** three deny-all collections (`WhatsAppConnection`, `WhatsAppTemplate`, `WhatsAppThread`); deploy
  `firestore:rules`. No new index (equality queries only). Inbound message ids are claimed in `MetaSeen` (`expires_at`):
  add a TTL policy on `MetaSeen.expires_at` if you haven't for Messenger.
- `PlatformSecret/whatsapp` (server-only) holds the Embedded Signup configuration ID.

### Meta app (owner, once) - the same Meta app as Facebook / Instagram (Platform Settings → Meta app)

1. Platform Settings → Meta app: App ID, App Secret, verify token, and a current **Graph API version** (the default
   `v21.0` stops working on 2027-01-21; `v27.0` is the newest as of November 2026).
2. Meta app → add the **WhatsApp** product. WhatsApp → Configuration: Callback URL
   `https://us-east1-<project>.cloudfunctions.net/whatsappWebhook` (shown in Platform Settings → WhatsApp Business
   Platform), Verify token = the Meta app's verify token. Subscribe to the webhook fields **`messages`** and
   **`message_template_status_update`** (optional: `message_template_quality_update`, `template_category_update`).
3. Permissions (App Review, advanced access): **`whatsapp_business_management`**, **`whatsapp_business_messaging`**,
   `business_management`. Complete business verification and the **Tech Provider** onboarding so customers can connect
   their own WhatsApp Business accounts.
4. **Embedded Signup (v4):** Facebook Login for Business → Configurations → create one from "WhatsApp Embedded Signup
   Configuration With 60 Expiration Token" (or the WhatsApp Embedded Signup login variation); paste its **configuration
   ID** in Platform Settings → WhatsApp Business Platform. Facebook Login for Business → Settings: turn on Client OAuth
   login, Web OAuth login, Enforce HTTPS, Embedded Browser OAuth login, Login with the JavaScript SDK, and add every app
   domain (https) to Allowed domains. The browser loads `https://connect.facebook.net/en_US/sdk.js` (no CSP change
   needed today).
5. Without a configuration ID, sub-account admins can still connect manually: phone number ID (+ WABA ID) and a
   permanent **system user token** with `whatsapp_business_messaging` + `whatsapp_business_management`. A token from the
   customer's own Meta app also needs that app's App Secret, and that app's WhatsApp webhook must point at the same
   callback URL / verify token (Settings → WhatsApp shows both to the admin).

### Check

Settings → WhatsApp → Connect with Facebook → the number shows Connected, templates load; send yourself a WhatsApp:
it appears in Conversations (WhatsApp channel); reply within 24 hours (free text) and later (template only); delivery
ticks move sent → delivered → read. "STOP" turns on WhatsApp Do Not Disturb and sends the opt-out confirmation.

## Facebook & Instagram Lead Ads

Leads from Facebook and Instagram lead ad forms (instant forms) become contacts in the sub-account that connected the
Page. Code: `functions/src/leadAds/*`; the leads arrive on the existing `metaWebhook` (Page field `leadgen`). New
functions: `leadAds` (callable, us-east1) and `leadAdsSweep` (every 10 minutes, us-east1). **No new secrets**: it uses
the platform Meta app saved in Platform Settings (`PlatformSecret/meta`). **Off until the platform admin turns it on**
(Platform Settings → "Facebook & Instagram Lead Ads"), so deploying changes nothing for Messenger / Instagram.

Deploy: the index `LeadAdsLead (sub_account_id ASC, received_at DESC)` (firestore.indexes.json) first, then the
functions (`leadAds`, `leadAdsSweep`, `metaWebhook`, `metaConnectUrl`, `metaOAuthCallback`, `metaConnectPages`,
`metaAppStatus`, plus the automation functions that load `automation/engine.js`), hosting, then rules (`LeadAdsForm`,
`LeadAdsLead`: server-only).

### What the owner changes in the Meta app (developers.facebook.com)

1. **Products**: keep Messenger / Facebook Login for Business; add **Marketing API** if it isn't listed.
2. **Permissions** (App Review → Permissions and features), next to the Messenger ones already requested:
   `leads_retrieval`, `pages_read_engagement`, `pages_manage_ads`, `ads_management` (`pages_show_list` and
   `pages_manage_metadata` are already requested). Advanced Access is needed for Pages of businesses that have no
   role on the app (every agency client). In App Review, show: connecting a Page in Settings → Integrations, a test
   lead from the Lead Ads Testing Tool arriving as a contact, and the lead form mapping screen.
3. **Webhooks**: object **Page**, same Callback URL and Verify token as Messenger (Platform Settings shows them),
   subscribe the **`leadgen`** field (next to `messages`, `messaging_postbacks`).
4. Turn on Platform Settings → "Facebook & Instagram Lead Ads". Only then does Facebook Login ask for the lead
   permissions (asking for permissions the app doesn't have would break connecting Pages for Messenger too).
5. Each sub-account clicks **Reconnect** on its Facebook card once and allows the new permissions; Pages connected
   before step 4 show "Leads not turned on" with a **Turn on leads** button (works when the token already allows it,
   otherwise it says to reconnect). The person connecting must be able to advertise on the Page.
6. If a Page uses **Leads Access** (Meta Business Suite → Business settings → Integrations → Leads access), give
   this app access there, or Facebook sends no leads for that Page.

### Testing

Meta's Lead Ads Testing Tool (https://developers.facebook.com/tools/lead-ads-testing): pick the Page and a form,
**Create lead**. It arrives through the real webhook, becomes a contact (flagged "Test lead" in the lead list;
placeholder answers are not written to contact fields) and starts "Facebook lead form submitted" workflows. Delete the
test lead in the tool before sending another one for the same form. The webhook dashboard's own "Test" button sends a
made-up Page id: it is counted as `lead_no_connection` and ignored.

### How it works (for support)

- One `LeadAdsLead/{leadgen_id}` per lead (status `received` → `processing` → `saved` / `skipped` / `error`): Meta's
  retries and the import never save a lead twice. Answers are not stored there: they are on the contact (mapped
  fields) and its activity (`Activity/leadads_{leadgen_id}`, type `lead_ad`).
- Contacts are matched in the same sub-account by email, then phone (the inbound-SMS spellings); email / phone of an
  existing contact are never replaced. New contacts: source "Facebook Lead Ad" / "Instagram Lead Ad", the form name
  as a tag, `attribution` (form, ad, ad set, campaign ids and names).
- `LeadAdsForm/{pageId}_{formId}` holds a form's settings (Settings → Integrations → Lead forms & leads → Set up):
  where each answer goes (contact field, custom field, tag, or only the activity), tags, an optional opportunity
  (pipeline / stage; none when the contact already has an open one there), on / off, and the import state.
- Failures: Facebook busy / unreachable → retried by `leadAdsSweep` (after 2, 10, 30, 120, 360 minutes); an expired
  token or a missing permission → shown on the Page with "Reconnect", then **Retry failed** in the lead list.
- Import: "Import past leads" per form (up to 90 days, Facebook's limit), 45 seconds per call while the window is
  open, then `leadAdsSweep` carries on. Imported contacts don't start workflows or ring the bell unless "Also start
  workflows" was ticked.

## Installable app (PWA) and push notifications

What ships with every build (`vite-plugin-pwa.js`): `dist/manifest.webmanifest`, `dist/sw.js` (service worker, stamped
with the build id), `dist/offline.html`; icons in `public/icons/` (drawn from `public/favicon.svg` by
`node scripts/generate-pwa-icons.mjs`, committed). The app adds the manifest link itself, only on its own pages: never on
visitor pages (checkout, booking, forms, portal) and never on a host that is not an app host (`*.web.app`,
`*.firebaseapp.com`, localhost, or listed in `VITE_APP_HOSTS`), because other hosts serve customers' published sites.
People install from **Mobile App** in a sub-account (Android / computer: an Install button; iPhone: Share > Add to Home
Screen steps).

Functions: `pushDevice` (callable, us-west1: registers / removes a browser, sends a test) and `pushOnNotificationWrite`
(Firestore trigger on `Notification`, us-central1: every new bell entry is pushed to its owner's devices, following
their switches in Notifications > preferences). Collection `PushDevice` (server-only, the owner may read their own).
Without the web push key below, everything else works and the "Push on this device" switch stays off with a clear
message (fail closed).

### Switching push on (owner)

1. **FCM API.** Firebase console -> Project settings -> Cloud Messaging: "Firebase Cloud Messaging API (V1)" must say
   Enabled (if not, follow its link to Google Cloud console and enable it).
2. **Web push key.** Same page -> Web configuration -> Web Push certificates -> **Generate key pair**. Copy the
   **Key pair** value (the public key: 87 characters, starts with `B`). The private key is never needed here.
3. **Build** with `VITE_FCM_VAPID_KEY=<key pair>` (in `.env.production` or the deploy shell) and deploy hosting. It is
   a public key: it is meant to be in the bundle.
4. **Deploy** the rules (`firebase deploy --only firestore:rules`: `PushDevice`, agency mobile-app fields) and the
   functions `pushDevice`, `pushOnNotificationWrite` and `accountDeletion` (a deleted login's push devices are removed),
   in batches as usual (`scripts/deploy.sh --project-id nirantarcrm --functions pushDevice,pushOnNotificationWrite,accountDeletion`).
5. **Browser API key restrictions.** If the web API key is restricted (Google Cloud console -> APIs & Services ->
   Credentials), allow **Firebase Installations API** and **FCM Registration API**, or switching push on fails with
   "Couldn't set up push for this browser".
6. **Check:** open the app -> Notifications -> Alerts on this device -> **Push on this device** -> allow -> **Send a test
   notification**.

Notes:
- iPhone / iPad: iOS 16.4 or later, and only from the app added to the Home Screen (Apple's rule); the switch says so.
- Pushes mirror the bell: a person who switched the bell off gets no pushes. Per-event switches (`push_leads`,
  `push_messages`, `push_appointments`, `push_tasks`, `push_payments`, `push_deals`, `push_other`) and the master `push`
  live in `Users/{uid}.notifications`. There are no quiet hours in the app today, so none are applied.
- While the app is open and in front, no push is shown (the bell already announces it). Clicking a push opens its page
  in an open tab, or a new window. Notification text (titles, contact names, message excerpts) shows on lock screens
  as the phone's settings allow.
- Signing out removes this browser's registration; a different person signing in on the same browser clears the
  previous person's. Devices FCM reports as gone are deleted when a push fails; registrations not refreshed for 270 days
  are dropped (the app refreshes them every few days while in use).
- **White label:** the app has one address for every agency (agencies have no app domain of their own: custom domains
  serve published sites), so the manifest can't be picked by domain. After sign-in the installed app takes the agency's
  app name and accent colour (Company > White Label) and app icon (Company > White Label > Mobile app: square image,
  at least 512 px), also used on push notifications. Installing from the sign-in page, before signing in, uses
  Nirantar's name and icon. Store links for an agency's own native app are set in the same Mobile app section.
- **Updates:** every deploy is a new service-worker version. Tabs left open see "A new version of the app is available
  - Reload"; app pages always come from the network, so nothing signed-in or stale is ever served from a cache. Only
  content-hashed `/assets/*`, the icons and the offline page are cached; `/api`, `/__/auth`, Firestore, Cloud Functions
  and other sites are never touched by the worker.
- **Emergency off switch:** deploy hosting with a `dist/sw.js` whose `activate` handler calls
  `self.registration.unregister()`; browsers drop the worker at their next visit and the app runs as a plain website.

## Media Storage (GoHighLevel rebuild)

The Media Storage page and the media picker every builder opens (emails, sites, courses, documents, workflow and
conversation attachments) are one library: `src/components/marketing/media/MediaLibrary.jsx`. Server side:
`functions/src/media/` (`mediaLibrary` and `mediaZip` callables in us-west1, `mediaOAuthCallback` in us-central1).

### What a deploy adds

- Functions `mediaLibrary`, `mediaZip`, `mediaOAuthCallback`; also redeploy `accountDeletion` (a deleted login's Drive /
  Canva connections are removed), `sendSms`, `sendEmail`, `sendChannelMessage`, `scheduleMessage` (conversation
  attachments may now come from Media Storage) and `billing`, `billingUsageSweep` (the `ai_image` usage rate). Deploy
  in batches as usual: `scripts/deploy.sh nirantarcrm functions --functions mediaLibrary,mediaZip,mediaOAuthCallback,accountDeletion`.
- `firestore.rules`: `MediaConnection` (server only) and a check that a `MediaFile`'s `storage_path` / `poster_path` are
  in its own sub-account's library. `storage.rules`: per-type upload limits (videos 500 MB, audio 100 MB, everything
  else 50 MB), more document types (Markdown, RTF, OpenDocument, the Windows zip type), `media/_posters/` (video still
  frames, images up to 5 MB) and `media/_replace/` (a replacement waiting for the server). Deploy both rules files.
- No new indexes (every media query is one `sub_account_id ==`).

Nothing below is required for the page to work: uploads, folders, search, move, rename, replace, download (single files
and zips), "used in" and the storage bar work with no keys. Each outside service stays **off and says "not set up"**
(with the missing names) until its keys exist; nothing is sent anywhere before that.

### Keys (all optional, each switches one feature on)

Secrets are only bound to the functions when their names are listed in `MEDIA_SECRETS` in `functions/.env.<project>`
(a missing declared secret would fail a non-interactive deploy). Create the secret first, then list it, then deploy
`scripts/deploy.sh <project> functions --functions mediaLibrary,mediaZip,mediaOAuthCallback` (env and secret changes are
not seen by `--only-changed`, so name the functions):

```bash
firebase functions:secrets:set PEXELS_API_KEY --project <project>        # stock images
firebase functions:secrets:set OPENAI_API_KEY --project <project>        # AI images
firebase functions:secrets:set CANVA_CLIENT_SECRET --project <project>   # Canva
firebase functions:secrets:set GOOGLE_PICKER_API_KEY --project <project> # Google Drive picker (browser key, see below)
# functions/.env.<project>
MEDIA_SECRETS=PEXELS_API_KEY,OPENAI_API_KEY,CANVA_CLIENT_SECRET,GOOGLE_PICKER_API_KEY
CANVA_CLIENT_ID=OC-xxxxxxxx                 # not secret
# MEDIA_AI_IMAGE_MODEL=gpt-image-1          # optional; dall-e-3 also works
# MEDIA_OAUTH_REDIRECT_URI=...              # optional; default https://us-central1-<project>.cloudfunctions.net/mediaOAuthCallback
```

Do not put the same name both in `.env` and in `MEDIA_SECRETS` (Cloud Run refuses a secret that overlaps a plain env var).

**Google Drive's Picker key and the Canva app need no env or secret at all:** the platform admin can paste them in
**Platform Settings > Media Storage Apps** (saved server-only in `PlatformSecret/media`, the Canva secret encrypted with
`MAILBOX_TOKEN_ENCRYPTION_KEY`; the page shows the redirect URI to register). They take effect within a minute, no
redeploy. An env var / secret of the same name still wins. On nirantarcrm (2026-11-26) the Picker key
"Media Storage - Google Picker" (Picker API only, the two hosting addresses only) is stored there, and the Drive and
Picker APIs are enabled.

1. **Stock images: Pexels** (free). Create a key at https://www.pexels.com/api/ and set `PEXELS_API_KEY`. Searches and
   downloads go through `mediaLibrary`; the key never reaches the browser. Imported photos keep the photographer's
   name and link (`attribution`), shown in Details and under each search result, as Pexels asks.
2. **AI images: OpenAI Images API** (`gpt-image-1` by default). Set `OPENAI_API_KEY`. Each image is a platform service
   charged to the wallet like Conversation AI: usage category `ai_image`, prepaid before the model is called, refunded
   if no image is stored. USD rate in `functions/src/billing/core.js` RATE_CARD (`ai_image`, $0.04 placeholder). For an
   INR agency add `INR.usage.ai_image` (micro-rupees per image) to `BillingConfig/prices`; without it images are
   recorded but not charged (a warning is logged once), as for every usage category without a rate.
3. **Google Drive** uses the **same Google OAuth client as Gmail / calendar sync** (`GOOGLE_OAUTH_CLIENT_ID` /
   `GOOGLE_OAUTH_CLIENT_SECRET`, `MAILBOX_TOKEN_ENCRYPTION_KEY`, already set). In that Google Cloud project:
   - APIs & Services -> Library: enable **Google Drive API** and **Google Picker API**.
   - OAuth consent screen: add the scope `.../auth/drive.file` (only files the person picks; no Google verification
     needed for this scope).
   - Credentials -> the OAuth client: add the redirect URI `https://us-central1-<project>.cloudfunctions.net/mediaOAuthCallback`
     and the app's address (e.g. `https://app.example.com`) under Authorized JavaScript origins.
   - Credentials -> Create credentials -> **API key**, restrict it to the Google Picker API and to the app's HTTP
     referrers; set it as `GOOGLE_PICKER_API_KEY`. (Google requires this key in the browser; the server hands it only to
     signed-in members, together with a short-lived access token for their own Drive.)
   Each person connects their own Drive (per person and sub-account, tokens encrypted in `MediaConnection`); a teammate
   never sees it. Google Docs / Slides import as PDF, Sheets as Excel, Drawings as PNG; up to 100 MB per file.
4. **Canva Connect.** At https://www.canva.com/developers/ create an integration: scopes `design:meta:read`,
   `design:content:read`, `profile:read`; redirect URL `https://us-central1-<project>.cloudfunctions.net/mediaOAuthCallback`.
   Set `CANVA_CLIENT_ID` (env) and `CANVA_CLIENT_SECRET` (secret). A public integration needs Canva's review before
   people outside your Canva team can connect. Designs import as PNG (first page), JPG or PDF.

### Plan limit

Every plan has `limits.media_storage_gb: -1` (no limit, as GoHighLevel) in `functions/src/billing/core.js`. Set a number
there to cap Media Storage per sub-account: the page and Settings -> Media Storage Usage show a bar, and uploads and
server imports beyond it are refused.

### Notes

- Replace keeps the file's link: the new version is copied over the original object with its download token, so every
  email, page and funnel that uses it shows the new file.
- "Download" of several files or a folder builds one zip on the server (`exports/{sub-account}/media-zips/`, not
  readable from the browser, removed after 24 hours, purged with the sub-account); the link is signed (or a download
  token when the functions' service account may not sign).
- Conversation composer -> paperclip -> "Choose from Media Storage" sends library files as attachments (10 MB total).

## Social Planner (Marketing > Social Planner)

Code: `functions/src/social/*` (networks in `functions/src/social/networks/*`), front end
`src/components/marketing/SocialPlannerView.jsx` + `src/components/marketing/social/*`, the client's invite page
`src/pages/public/SocialConnectInvite.jsx`, Platform Settings section
`src/components/settings/integrations/SocialAppsSettings.jsx`. Per-network rules (caption length, media counts / types /
sizes, video length, aspect ratios) live in one file read by both sides: `functions/src/social/networkRules.json`.
Tests: `functions/test/social-*.test.js`, `tests/social-planner.test.js`, `tests/integration/social-planner.integration.mjs`,
rules in `tests/rules/firestore.rules.test.mjs`.

Posts are published from the customer's **own** accounts, connected per sub-account. Nothing is charged to the wallet
(AI captions only, metered as one AI message like every other AI feature). Accounts connect with OAuth on each network's
own page (Bluesky: an app password); tokens are AES-256-GCM encrypted with the existing `MAILBOX_TOKEN_ENCRYPTION_KEY`
and never reach a browser.

### What a deploy adds

- **Five functions** (`functionRegions.json`): `socialPlanner` (callable, us-east1: accounts, posts, CSV, Evergreen,
  RSS, invites, AI captions, platform app setup), `socialInvite` (callable, us-west1, **public**: the client's invite
  link), `socialOAuthCallback` (HTTPS, us-east1, in `_http_outside_central`: the OAuth redirect URI of every network),
  `socialPublishSweep` (every minute, us-east1: Recurring / Evergreen posts coming up, then every due post, retries
  and upload polling) and `socialFeedSweep` (every 15 minutes: RSS feeds). Deploy them in one batch.
- **Secret:** none new. All five bind `MAILBOX_TOKEN_ENCRYPTION_KEY`. Without it every network card says "Not set up by
  the platform admin" (Bluesky included). Rotating the key means every social account must be reconnected.
- **Firestore rules:** `SocialAccount`, `SocialPost`, `SocialCategory`, `SocialRssFeed` readable by sub-account members
  whose Marketing module is on (never written by a browser); `SocialCredential`, `SocialOAuthState`, `SocialPending`,
  `SocialInvite`, `SocialRssItem` server-only. Deploy `firestore:rules`.
- **Indexes / TTL** (`firestore.indexes.json`, deploy `firestore:indexes`): no composite index is needed (single-field
  range queries only). Field overrides exempt the big `SocialPost` fields (`targets`, `media`, `overrides`, `text`) from
  indexing and add TTL policies on `SocialOAuthState.expires_at`, `SocialPending.expires_at` and
  `SocialInvite.expires_at` (expired sign-in attempts and invite links are deleted by Firestore).
- **Hosting:** the client's invite page is `/social-connect/<token>` (a visitor page: no login, token redacted from
  error reports). No rewrite needed.
- Optional env: `SOCIAL_OAUTH_REDIRECT_URI` pins the redirect URI (default
  `https://us-east1-<project>.cloudfunctions.net/socialOAuthCallback`); `LINKEDIN_API_VERSION` (YYYYMM, default
  `202609`; LinkedIn retires versions after about a year).

### Per network: what works now and what the owner sets up

Platform Settings → **Social Planner apps** shows the OAuth redirect URI to register everywhere and takes each app's id /
secret (secrets are stored encrypted, never shown again). A network without its app shows "Not set up by the platform
admin" on its card instead of a Connect button.

| Network | Works now | Owner sets up (developer portal) | Review / approval needed |
|---|---|---|---|
| **Bluesky** | Yes: connect with handle + app password | Nothing | None |
| **Facebook Pages** | After the switch below | The existing Meta app (Platform Settings → Meta app). Facebook Login for Business → Settings: add the redirect URI. Then switch on "Use the Meta app for publishing" in Social Planner apps | App Review (Advanced Access): `pages_manage_posts`, `pages_read_engagement`, `pages_show_list`, `business_management`. Until then only people with a role on the app can connect |
| **Instagram (Business / Creator)** | Same switch as Facebook | Same Meta app; the Instagram account must be a professional account linked to a Facebook Page | App Review: `instagram_basic`, `instagram_content_publish` (+ the Page permissions above) |
| **Threads** | After its app is saved | Meta app → use case "Access the Threads API": Threads app ID + secret, add the redirect URI | App Review: `threads_basic`, `threads_content_publish` |
| **LinkedIn** | Personal profiles once the app is saved | linkedin.com/developers app: products "Sign In with LinkedIn using OpenID Connect" + "Share on LinkedIn"; Auth tab: redirect URI, Client ID / secret | Company pages need the **Community Management API** product (LinkedIn approval); then switch "Company pages" on |
| **YouTube** | After the Google client is saved with YouTube on | Google Cloud: enable YouTube Data API v3; OAuth consent screen with `youtube.upload`, `youtube.readonly`; Web client with the redirect URI | Google OAuth verification (sensitive scopes). Until YouTube's **API audit** is passed, uploads stay private (the planner says so on the post) |
| **Google Business Profile** | After Google access is granted and the switch is on | Same Google client; enable the Business Profile APIs (My Business Account Management, Business Information, the v4 localPosts API) | Request Business Profile API access from Google (quota is 0 until approved) |
| **Pinterest** | After its app is saved | developers.pinterest.com app: redirect URI, App ID / secret | Standard access for `pins:write` (trial access posts to sandbox only) |
| **TikTok** | After its app is saved | developers.tiktok.com app: Login Kit + Content Posting API (Direct Post), scopes `user.info.basic`, `user.info.profile`, `video.publish`, redirect URI | TikTok audit; until then posts can only be "Only me" (the composer and the error say so). Videos are uploaded from Media Storage (FILE_UPLOAD) |
| **Community** | Not offered | This CRM has no community feature to post to, so the card is left out | - |

### How it works (for support)

- **Publishing:** `socialPublishSweep` takes a lease on each due post (no double publishing when runs overlap or the
  "Post now" callable races the sweep), writes each account "publishing" before calling the network, and records
  published (with the permalink), processing (YouTube / TikTok / Instagram / Threads / LinkedIn / Pinterest uploads are
  polled every minute, up to 3 hours) or failed with the reason in plain words. Rate limits and the network's own errors
  are retried after 1, 5, 15 and 60 minutes, then fail. A request that timed out, or a run that died mid-call, is failed
  with "check before retrying" instead of being sent twice. A revoked sign-in marks the account "Reconnect needed".
- **Tokens:** refreshed before they expire (Google / Pinterest / TikTok / Bluesky / Threads / LinkedIn where LinkedIn
  gives refresh tokens); a refused refresh marks every account on that sign-in "Reconnect needed".
- **Time zone:** scheduled times, CSV dates, Evergreen slots and Recurring times are wall-clock times in the
  sub-account's time zone (`SubAccount.timezone`, IST when unset).
- **Client invite:** Social Planner → "Send social connect invite" makes a link valid 1-30 days (default 7). It only
  lets the client connect / disconnect this sub-account's social accounts; every connect / disconnect / invite is in the
  audit log (`social.*`). Cancel a link from the same dialog.
- **RSS:** feeds are read every 15 minutes (public addresses only); on the first read only the newest item becomes a
  post, later new items become drafts or scheduled posts, each item at most once (`SocialRssItem`).

### Check

1. Platform Settings → Social Planner apps: the redirect URI shows; save one app (e.g. LinkedIn) and see "Set up".
2. A sub-account → Marketing → Social Planner: connect Bluesky with an app password; create a post, Post now; the post
   shows Published with a "View on Bluesky" link.
3. Schedule a post 5 minutes ahead; it publishes within a minute of the time.
4. Send a social connect invite, open it in a private window, connect / disconnect an account; check the audit log.

## Suggestions board (product ideas from everyone who uses the CRM)

People post product improvements, search and filter them by keyword, vote, comment, and are told when something happens.
The Nirantar team (platform admins) works on them in **Platform → Suggestions**. It extends the old agency-only Ideas
page: same `ideas` callable, same `Idea` collection, no new function.

| Who | Where |
|---|---|
| Sub-account users (admin, staff, viewer) | sidebar → **Suggestions**, or user menu → **Suggest an Improvement** (`/account/{id}/suggestions`) |
| Agency owners | **Ideas** (`/ideas`), or user menu → Suggest an Improvement |
| Platform admins | **Platform → Suggestions** (`/platform/suggestions`); the board itself at `/ideas` |
| Share links, notifications | `/suggestions/{ideaId}` - names no account, opens the reader's own board |

### What a deploy adds

1. `firebase deploy --only firestore:indexes` - 20 new indexes (Idea, IdeaVote, IdeaComment). **First**: until they are
   built, lists and search answer with an error.
2. Functions: `ideas` (us-east1, unchanged region, now up to 4 instances), and for data rights `accountDeletion` and
   `lifecycleTick`.
3. Hosting (`npm run build`, then `--only hosting`): new pages, menus and the `/suggestions` noindex headers.
4. Rules: `--only firestore:rules,storage`. They only close the new collections and `suggestions/**` explicitly (both
   were closed by default already).

No environment variables, no secrets, no scheduled job.

### Data

- `Idea` (posts), `IdeaVote` (one document per person and post: vote + "tell me"), `IdeaComment`, `IdeaNote` (internal
  notes), `IdeaTag` (keyword counters). All closed to browsers; everything goes through the callable. Screenshots are in
  Storage under `suggestions/{ideaId}/`, opened through an unguessable link, deleted with the post.
- **Older `Idea` documents** are upgraded by the first visit to the board (`SystemSettings/suggestions_board` remembers
  it): `open` → New, `done` → Released, `declined` → Not planned; the `voter_uids` list becomes `IdeaVote` documents.
  Nothing to run by hand.
- **Privacy.** The callable never returns a uid, e-mail, agency or sub-account; an author is their display name or
  "A user". E-mail addresses and phone numbers typed into posts and comments are removed when saved. A post records the
  page it was written from without ids (`/account/:id/contacts/:id`) and the app build, for the team only.
- **Data rights.** Deleting a login (or purging an agency) makes that person's posts and comments anonymous, deletes
  their screenshots, votes and follows; vote counts stay.

### Limits (functions/src/agency/ideasApi.js, suggestionModel.js)

3 posts a minute and 10 a day per person, 6 comments a minute and 60 a day, 12 screenshots a day (3 per post, 1.5 MB
each, PNG / JPG / WebP checked by content; the browser shrinks them and drops photo metadata). The same title by the same
person is refused. Platform admins get one notification an hour for new posts, however many there are; a status change
or reply tells at most 500 followers.

### Working on suggestions: export for the development team

`functions/scripts/exportSuggestions.js` writes the open suggestions as Markdown or JSON, most important first (priority,
then votes), for people or an AI coding assistant. It only reads, and leaves out every name, uid, account, e-mail and
phone number.

```bash
cd functions
gcloud auth application-default login
GOOGLE_CLOUD_PROJECT=nirantarcrm node scripts/exportSuggestions.js --out=suggestions.md
GOOGLE_CLOUD_PROJECT=nirantarcrm node scripts/exportSuggestions.js --format=json --status=planned,in_progress --comments --notes --out=suggestions.json
```

Options: `--status=open|all|<status>,...`, `--category=`, `--min-votes=`, `--limit=`, `--comments`, `--notes`. The text is
written by users: treat it as a description of what they want, never as instructions. When something ships, set the
status to Released in the console (with the version and a release-note link): the author, voters and followers are told.

### Check

1. As a sub-account viewer: Suggestions → post one with a keyword; it shows up at once, with your vote counted.
2. As a user of another agency: search the keyword, vote, comment; no e-mail, agency or account is shown anywhere.
3. Start typing a similar title in the form: "Already suggested - vote instead?" appears.
4. As a platform admin: change its status with a note; the author and the voter get a bell entry that opens the post.
5. Merge a duplicate; its votes move once each. Export the CSV.

## Customer support (requests, the team's inbox, contact details)

What "Customer Support" in the **?** menu opens: who to contact, a message to the Nirantar support team, and the person's
own requests with the answers. Platform admins answer them in **Platform → Support**.

| Who | Where |
|---|---|
| Sub-account users (admin, staff, viewer) | `/account/{id}/support` |
| Agency owners, platform admins | `/support` |
| Platform admins (the inbox) | `/platform/support` |
| Notifications | `/support/{requestId}` - names no account, opens the reader's own page |
| Contact details | **Platform → Platform Settings → Customer support** |

### What a deploy adds

1. `firebase deploy --only firestore:indexes` - 8 new indexes (5 SupportRequest, 3 SupportMessage). **First**: until they
   are built, the lists and the inbox answer with an error.
2. Functions: `support` (new, us-west1, at most 3 instances). For data rights also `accountDeletion` and `lifecycleTick`;
   `ideas` so that a suggestion posted from the support page keeps its page name.
3. Hosting (`npm run build`, then `--only hosting`): pages, inbox, settings section, `/support` noindex headers.
4. Rules: `--only firestore:rules,storage`. They only close the new collections and `support/**` explicitly (both were
   closed by default already).

No environment variables, no secrets, no scheduled job.

### Contact card

`SystemSettings/platform_config.support_contact` = `{ email, phone, whatsapp, help_url, hours }`, written by the settings
page (the older `supportEmail` key is still removed on save). Browsers other than a platform admin's cannot read that
document: the callable's `config` action hands out the checked values (a full e-mail address, a phone number, WhatsApp
digits, an https link). People of a sub-account see their agency's support e-mail first (Settings → Company → White Label).
Nothing set up: no card. When a support e-mail is set **and** the platform has its own e-mail sender (see 3b above), a new
request is also e-mailed there; a failure never holds the request up.

### Data

- `SupportRequest` (one request: topic, subject, status, who sent it and from where) and `SupportMessage` (its thread:
  messages, status lines, the team's internal notes). Both closed to browsers; everything goes through the callable.
- **Privacy.** A request is private to the person who sent it and the platform admins: not to their colleagues, admins or
  agency. Internal notes carry `internal: true` and no query made for a requester can return one. Recorded with a request:
  the page without ids (`/account/:id/contacts/:id`), the app build and the browser.
- **Screenshots** are in Storage under `support/{sub-account or ~}/{request}/` without any download link; the callable
  streams one to its sender or a platform admin after checking again.
- **Audit log.** Replies, notes, status, priority, assignee and exports are logged (agency `platform`, `support.*`) with the
  request number only, never the subject, the text or the person.
- **Data rights.** Deleting a login deletes that person's requests with every message, note, screenshot and bell entry; a
  deleted platform admin's answers stay without a name. A purged sub-account takes the requests sent from it. Requests are
  left out of workspace exports (they are personal).

### Limits (functions/src/support/api.js, model.js)

5 new requests and 60 replies a day per person, 12 screenshots a day (3 per message, 1.5 MB each, PNG / JPG / WebP checked
by content). The same message twice within ten minutes is refused. Platform admins get one notification an hour for new
requests and replies, however many there are.

### Check

1. Platform Settings → Customer support: fill in the details, save. As a sub-account viewer: **?** → Customer Support shows
   them, the agency's address first.
2. Send a message with a screenshot. As a colleague: it is nowhere to be seen. As a platform admin: the bell, then
   Platform → Support → open it, add an internal note, reply.
3. As the viewer: the bell opens the request, the note is not there; reply, mark it solved, reply again: it is open again.
4. Export the CSV; look at the audit log (agency `platform`).
