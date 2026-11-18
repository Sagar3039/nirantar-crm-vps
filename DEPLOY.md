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
  template. This rebuild sends free-text only; template sends are a
  follow-up if you need proactive WhatsApp outreach.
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

### 3b. Who sends one-time credentials (set / reset-password links, member sign-in links)

A one-time credential **never** goes through a sub-account's or agency's own SendGrid account (whoever runs that
account can read what passes through it). `functions/src/lib/credentialMail.js` picks, per email:

| Platform sender configured? | What the person receives | `delivery` returned / recorded |
|---|---|---|
| Yes: an `EmailSettings` doc with `sub_account_id: "agency_default"` and **no `agency_id`** (Settings -> Email as a platform admin), or `SENDGRID_API_KEY` in the functions environment (`functions/.env`; a Secret Manager secret only reaches functions that bind it, and none bind `SENDGRID_API_KEY` today) | Our branded email (agency System Email template) with the link, sent through the platform's SendGrid with click / open tracking off | `platform_sendgrid` |
| No (production today), or the platform send fails | **Firebase Auth's own email** (Identity Toolkit `accounts:sendOobCode`): "Reset your password" for invites / owner setup / Add team member / Forgot password, "Sign in to ..." for member-portal sign-in links. Then, best effort, a branded notice **without any link** through the sub-account's (or agency's) normal sender, telling them to look for that email; skipped when the tenant has no sender | `firebase_auth` |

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
- **Recommended:** configure a platform SendGrid sender (either option in the table; the doc's `from_email` must be a
  SendGrid-verified sender, or set `PLATFORM_FROM_EMAIL` with the env key) so these emails are branded and sent from
  your own domain instead of Firebase's default `noreply@<project>.firebaseapp.com`.
- Callables report the channel: `inviteSubAccountStaff` / `resendStaffInvite` / `addTeamMember` /
  `assignSubAccountOwner` return `delivery` (`platform_sendgrid` | `firebase_auth` | `tenant` = notice only, for an
  existing login | `null` = nothing sent), and `Users.invite_delivery` records it. A membership grant stores it in
  `MemberAccess.welcome_email.delivery` (`welcome_notice: "sent" | "not_sent"` for the link-free welcome). No temporary
  password is ever emailed; `tempPassword` is only returned to the admin when nothing reached the person.

### 4. Firestore TTL and indexes

- `firestore.indexes.json` declares a TTL policy on `SiteVisit.expires_at` (`fieldOverrides`, `ttl: true`), deployed
  with `firestore:indexes`. If your CLI version ignores it: Console -> Firestore -> TTL -> collection `SiteVisit`,
  field `expires_at`. Without it the small dedupe markers just accumulate.
- New composite indexes (ScheduledMessage, Appointment, FormSubmission, memberships, AuditLog, UrlRedirect, PayCoupon,
  Activity by type) are in `firestore.indexes.json`. Every query that uses one falls back to a slower path until the
  index finishes building.

### 5. Hosting rewrites added

`/webhooks/email-inbound` -> `emailInbound`, `/webhooks/sendgrid-events` -> `sendgridEvents`,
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
