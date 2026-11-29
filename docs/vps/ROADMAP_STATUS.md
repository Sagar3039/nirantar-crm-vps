# VPS migration: roadmap status

Phases from [DESIGN.md](DESIGN.md) section 9, decisions in [DECISIONS.md](DECISIONS.md). Updated 2026-11-29.
Status: `[x]` done (merged or on a branch named in the line), `[~]` in progress, `[ ]` not started.
Each agent updates its own lines; branch names say where the work is until it is merged to `main`.

## Phases

- [~] **0. Platform**: server hardening, Compose (PostgreSQL 17, Caddy, api, worker), backups, health checks
  (branch `vps-infra`, then `vps-deploy`). Off-site backups on hold (DECISIONS.md #2). Staging DB `nirantar_staging` (#6).
- [~] **1. CRM core**: contacts and companies API, cursor pagination, trigram search, bulk tags, recycle bin, SSE live
  updates, outbox worker (audit, last activity) on `main`; front-end adapter behind `VITE_CONTACTS_BACKEND=postgres`.
  Firestore -> Postgres loader + verifier `migration/importer/` (branch `importer`): tenancy, companies, contacts, Recycle
  Bin, tags, contact activities; idempotent, no outbox events, Storage links rewritten; staging loaded for all
  sub-accounts (production `nirantar` not loaded). Still to do: writes from the browser (branch `writes`), CSV imports
  and bulk jobs as worker jobs, smart lists, duplicates / merge, export, custom field definitions; per sub-account
  cutover (Testing first, FranNest last; DECISIONS.md #4).
- [ ] **2. Opportunities**: Pipeline, Deal / Opportunity, OpportunityView; "only assigned data" filter in SQL (DECISIONS.md #1).
- [~] **3. Conversations, SMS, voice**: schema, API, signed Twilio webhooks, voice token / call control, scheduled
  sender, delete job and the front-end flag (`VITE_CONVERSATIONS_BACKEND`) ([CONVERSATIONS.md](CONVERSATIONS.md)).
  Workflows wired (branch `integrate`): SMS service, inbound / call triggers; importer loads Activity (one `activities`
  table, migration 102), ConversationState, SmsInboundSeen, ScheduledMessage, TwilioCredentials, CallRecording. Still to
  do: billing hooks, MSG91 / Meta WhatsApp, inbound recovery, recordings page; then per-sub-account number cutover.
- [~] **2. Opportunities** (branch `opportunities`): `server/migrations/301_opportunities.sql` (pipelines, deals,
  deal_contacts, opportunity_views; outbox deal.created / updated / stage_changed / status_changed / assigned / deleted,
  pipeline.*), API `server/src/routes/opportunities.js` (board per stage with counts / sums / weighted sums and a cursor
  per column, list, CRUD, move, links, saved views), jobs (bulk update / delete / create from contacts, stage delete +
  rename, move / delete pipeline, CSV import), worker handlers (audit, contact -> deal copies, deal -> contact roll-up),
  "only assigned data" in SQL (owner or follower). Front end behind `VITE_OPPORTUNITIES_BACKEND=postgres`
  (`src/lib/opportunitiesApi*.js`; board reads, deal create / edit / delete, pipeline CRUD). Branch `gaps-app-pipeline`:
  pipeline manager stage moves / renames saved through PATCH `moves` (server job in the same transaction), bulk
  actions / create-from-contacts / move-pipeline / CSV import on the PG job routes (report from the job's failed rows),
  board Undo restores last_stage_change / last_status_change / won_at / lost_at (`restore_times`), opportunity Activity
  entries written by the worker from a person's deal changes (`deal_activity` handler, Firebase titles; Activity tab
  reads `GET .../deals/:id/activity`, migration 997), board card signals from `POST .../deals/card-signals`, contact
  page opportunities on the API, dashboard numbers / pipelines / campaigns / activity stream from the VPS. Still to
  do: the Firestore -> Postgres loader for Pipeline / Deal / Opportunity / OpportunityView, stale-deal sweep.
- [ ] **3. Conversations, SMS, voice**: webhooks dual-run per number, `messages` partitioned by month.
- [~] **4. Email** (branch `email`): `server/migrations/502_email.sql` (email_templates, campaigns, campaign_recipients
  = CampaignRecipient for campaigns / bulk / workflow rows, email_messages send log, email_suppressions, email_events
  receipts, email_mailboxes skeleton), `server/src/email/*`: one send service on SES v2 (suppression list, 24 h quota +
  pacing from SES GetAccount, idempotency keys, From only on verified domains, raw MIME for attachments) registered
  as the workflow `email` + `templates` services; campaigns (audience, A/B subject test, schedule) and bulk email
  (now / scheduled / drip via the vendored bulkSchedule, pause / resume / run now / cancel; jobs rows the generic runner
  never claims) sent by the email dispatcher in the worker (claim committed before send: at most once; throttling /
  quota back in line; 4 % bounce breaker); open pixel `/t/o`, click redirect `/t/c`, unsubscribe page + RFC 8058
  one-click; `POST /hooks/ses-events` (SNS signature, topic allowlist `SES_SNS_TOPIC_ARNS`, account check,
  subscription confirm) -> recipient state, counters, contact DND, suppression, timeline, outbox
  campaign_recipient.updated (workflow triggers email opened / clicked / bounced); staff notification emails.
  Front end behind `VITE_MARKETING_BACKEND=postgres` (`src/lib/marketingApi*.js`: campaigns, email templates, bulk email,
  Media Storage). Importer step `marketing`. SES events: configuration sets / SNS topics `nirantar-vps-events`
  (+ `-staging`) subscribed to `/api/hooks/ses-events` (deploy/vps/README.md "SES events"). Still to do:
  sub-account sender identities / domains (EmailSettings, DKIM), Gmail / Outlook sending + sync (skeleton only), SMS
  campaigns, workflow emails with tracked recipient rows, the email settings / statistics pages, SES production access.
- [~] **5. Automations / workflows**: engine, schema, API, scheduler and tests on branch `workflows` (detail below);
  front end behind `VITE_WORKFLOWS_BACKEND=postgres` (callables routed; builder / list writes still Firestore).
- [~] **6. Calendars / bookings** (branch `calendars`, [CALENDARS.md](CALENDARS.md)): schema `401_calendars_core.sql` /
  `402_calendars_sync.sql`, the Firebase availability engine / booking helpers / provider adapters vendored unchanged,
  staff API (calendars, groups, schedules, preferences, appointments, blocked time, availability, staff booking),
  public booking + signed manage links (view / reschedule / cancel), double-booking prevention (per-host advisory locks
  + slot re-check in the transaction), reminders sweep (off until `CALENDAR_REMINDERS_ACCOUNTS` names the sub-account),
  outbox `appointment.*` for workflow triggers and waits, `GET /v1/appointments` on the public API, Google / Outlook
  two-way sync + Cal.com / Calendly imports behind `CALENDAR_SYNC_ENABLED` (off), importer step `calendars`, front end
  behind `VITE_CALENDARS_BACKEND=postgres`; workflow "update appointment status" action; contact page, pipeline
  modal Appointments tab, search, workflow lookups, site editor through the flag (`src/lib/appointmentsStore.js`).
  Still to do: .ics attachments, people reconnect their calendars after cutover (board card signals: branch `gaps-app-pipeline`).
- [~] **7. Marketing, social, reputation, lead ads**: lead ads ingestion done on branch `opportunities`
  (`server/src/leadAds/*`, `POST /hooks/meta/leadgen` with X-Hub-Signature-256, retry sweep in the worker every
  10 min, contact + optional deal + activity, outbox lead_ad.saved). Still to do: the lead-ads settings callable
  (forms list / mapping / enable page / import of past leads). The shared Meta webhook is on the VPS (branch `meta`,
  `/hooks/meta`: Page leadgen changes go to `ingestLeadgen`); social planner on branch `meta` (META.md).
- [~] **8. Sites, forms, memberships, documents**: public intake done on branch `opportunities`
  (`server/migrations/302_public_intake.sql`, `POST /submitForm`, `GET /sitesPublic/form`: honeypot, fill-time trap,
  6/min per IP, 120/min per form, validation port of sites/forms.js, contact through repo/contacts.js, FormSubmission
  row with outbox form_submission.created, activity), staff notification e-mail (sent only by the email dispatcher,
  idempotency key per address; `src/events/formNotify.js`). Lead-ad Page tokens sealed with CREDENTIALS_KEY
  (`310_lead_ads_token_sealed.sql`). Still to do:
  site page rendering / `/track` / conversions, the form builder writes (forms are loaded from the export).
  Sites, funnels and memberships (branch `sites`, [SITES.md](SITES.md)): migrations 701 / 702, builder API with versions,
  publish / unpublish, server-rendered `/s/*` pages with SEO tags and sitemaps, custom domains (DNS verify + Caddy
  on-demand TLS `ask`, `/sites-host/*` rendering, URL redirects, robots), views / conversions, form builder writes;
  memberships content / offers / grants / drip / portal (access from PostgreSQL, Firebase email-link sign-in kept),
  welcome e-mails via SES, imports as jobs, payment-linked grants from billing's `payment.*` / `subscription.*` outbox events,
  importer steps `sites`, `memberships`, flags `VITE_SITES_BACKEND` / `VITE_MEMBERSHIPS_BACKEND`. Documents not started.
  Branch `gaps-app`: custom-domain re-verification sweep (993), VPS DNS help in the editor (A / AAAA to the server),
  conversions once per page and browser session, live SSE reloads in Sites / Memberships / AI agents / reputation /
  chat (`src/lib/liveUpdates.js`), audit entries for Automation / Campaign / Form / Document / CustomField / Tag (992),
  app CSP in report-only mode with `POST /v1/public/csp-report` (994, SECURITY.md).
- [~] **9. Payments + platform billing** (branch `billing`, [BILLING.md](BILLING.md)): plans / entitlements / trial / dunning / locks / retention sweep, usage metering + wallets (whoPays), GST invoices + PDFs, notices via SES, admin endpoints (manual payments); sub-account invoices, estimates, links, products, coupons, credit notes, subscriptions, recurring, reminders, overdue events; `manual` provider + Razorpay adapter and webhook behind config (off); importer step `billing`; front-end flag `VITE_BILLING_BACKEND`. Still to do: gateway charging, SaaS mode, add-ons / pause, GSTR-1, usage call sites in conversations / email.
- [~] **10. Tenancy, users, team, billing locks**: reads done on branch `tenancy`; writes, audit log, bell, reporting roll-ups,
  custom values on branch `admin` ([ADMIN.md](ADMIN.md): `801_admin.sql`, `server/src/admin/*`, callables at
  `/v1/callables/<name>`, importer step `admin`, front end behind `VITE_TENANCY_BACKEND=postgres`). Logins are still
  created by the person signing up through Firebase Auth (placeholder profile claimed on the first verified sign-in).
- [~] **11. Storage / media**: export and mirror tooling on branch `migration-auth-storage` (AUTH_STORAGE.md); the 11
  objects copied to `/srv/nirantar/files/staging` (uid 1000, not web-public; `migration/importer/files-to-vps.sh`); the
  loader rewrites stored Firebase Storage URLs to `/api/v1/files/<path>`. Files route on branch `email`
  (`server/src/files/*`, `501_files.sql`): `GET /v1/files/<path>` (public prefixes; Media Storage "anyone with the
  link" like the token URLs; private ones with a 15-min HMAC signature, a Bearer token or the HttpOnly file-session
  cookie + per-sub-account check; platform-only prefixes for platform admins; Range, nosniff, sandbox CSP, risky types
  as downloads), `POST /v1/files/sign`, `/v1/files/session`, uploads with the storage.rules size / type limits and a
  content sniff, Media Storage library (files, folders, rename / move / tags / replace same link / poster / delete /
  signed download); `/srv/nirantar/files/<production|staging>` mounted at `/srv/files` in api + worker. Importer loads
  MediaFile / MediaFolder and `stored_files` from the storage manifest. Not on the VPS yet: stock images, AI images,
  Google Drive / Canva imports, zips, "used in", the plan's storage limit.
- [~] **Apps: documents & contracts, reputation, live chat, AI agents** (branch `apps`, [APPS.md](APPS.md)):
  Firestore-compatible document store over PostgreSQL (`server/src/apps/`) running the vendored Firebase logic;
  documents (send / sign / void / remind / sweep / pay after signing, public signing page), reputation (review
  requests, settings, reviews, widget), website chat (VPS-signed visitor tokens, inbox entries, agent replies),
  Conversation AI (inbound queue, auto replies / suggestions, Claude over HTTP, `ai_agent` metering); workflow steps
  `send_document`, `send_review_request`, `ai_generate`; importer step `apps` (staging loaded + verified); flags
  `VITE_DOCUMENTS/REPUTATION/LIVECHAT/AI_BACKEND`; list reads of those pages + dashboard on the VPS (branch `meta`).
  Still to do: mailbox sending, chat message history export.
- [~] **AI assist across the CRM** (branch `ai-assist`, [AI_ASSIST.md](AI_ASSIST.md)): rewrite tone / fix / shorten /
  expand / translate / continue on every composer and text field, Suggest Replies / Draft Reply / Analyse in
  conversations, AI summary (contact), AI insights (deal), daily briefing (dashboard), Ctrl+J on any text box; only
  suggests (never sends); Opus 5.5 over the official SDK (also Conversation AI now), streaming, refusal fallbacks,
  prompt caching, `ai_agent` metering, audit without text; flag `VITE_AI_ASSIST=on`. Needs: release + front-end flag.
- [~] **WhatsApp Cloud API, Messenger / Instagram, Social Planner** (branch `meta`, [META.md](META.md)): vendored
  `conversations/whatsapp/*`, `meta/*`, `channels.js`, `social/*` on the document store (`961_meta.sql`), shared Meta
  webhook `/hooks/meta` (X-Hub-Signature-256 on the raw body; Page leadgen -> lead ads) + `/hooks/whatsapp`, Facebook
  Login connect flow (Page tokens sealed in `lead_ads_pages`), WhatsApp connect / templates / free-form sends routed
  through Meta, steps `send_whatsapp_template` / `send_channel_message`, `whatsapp` metering, Social Planner callables,
  lists, invites and sweeps (off with AUTOMATED_SENDS=off), importer step `meta` (tokens not copied: reconnect),
  flags `VITE_WHATSAPP/META/SOCIAL_BACKEND`. Still to do: bulk WhatsApp on the VPS, per-app webhook cutover.
- [ ] **12. Scheduled jobs** (22 `onSchedule`): worker cron with an advisory-lock leader.
- [ ] **13. Hosting**: Caddy serves the Vite build at `/`, API at `/api/*` on `srv2214325.hstgr.cloud` (DECISIONS.md #3).
- [~] **14. Identity**: Phase A (Firebase ID tokens verified with Google public keys only) done on branch `tenancy`;
  phase B (own auth, scrypt -> argon2id) planned in AUTH_STORAGE.md, export tooling on `migration-auth-storage`.

## Phase 10 detail: tenancy and identity

Done (branch `tenancy`):

- [x] `server/migrations/003_tenancy.sql`: `users` (Firebase uid PK, email citext, role, status, home `agency_id`,
  `assigned_subaccounts`, `permissions`, `restrict_assigned_data`, the rest in `data`), `user_subaccount_access`
  (normalized `subaccount_access`), `agencies`, `sub_accounts` (agency, owner, plan, labs features, settings,
  lifecycle / billing lock state), `tenant_locks` (TenantLock markers, same ids), `platform_settings` (SystemSettings).
- [x] `server/src/repo/tenancy.js`: Firestore document <-> rows (`upsertUserDoc`, `upsertSubAccountDoc`,
  `upsertAgencyDoc`, `setTenantLock`, `upsertPlatformSetting` for the loader; `get*Doc` return the documents as they
  were in Firestore).
- [x] `server/src/auth/firebase.js`: no Firestore, no credentials. ID tokens checked against Google's public
  certificates (aud / iss `nirantarcrm`); profiles, sub-accounts, locks, maintenance mode read from PostgreSQL, 30 s cache.
- [x] Read endpoints: `GET /v1/me` (profile + agencies + switcher list), `GET /v1/agencies/:id`, `GET /v1/accounts/:id`
  (document, locks, maintenance, whether it can be opened).
- [x] Tests: every user x sub-account x action decided identically from PostgreSQL and from Firestore-shaped fixtures,
  locks and maintenance from PostgreSQL, cache expiry, token checks, the routes.

To do:

- [x] **Loader**: `migration/importer/load.mjs` (branch `importer`) calls the `upsert*` functions above for `Users`,
  `Agency`, `SubAccount`, `TenantLock`, `SystemSettings` from the NDJSON export, in one transaction; locks no longer in
  the export are removed. Re-run `migration/importer/to-vps.sh <export> --only tenancy` after a fresh export.
- [ ] **Keeping Postgres in step while Firebase still owns tenancy writes**: the API must not read Firestore, so role
  changes, invitations, new sub-accounts and billing locks made in the Firebase app reach the VPS only through a fresh
  export + reload. Until the writes below move, re-run the tenancy export/load (small: ~12 users, 10 sub-accounts,
  6 agencies) before each cutover and on a schedule from the owner's PC, or freeze team changes during the transition.
- [x] Front end: AuthContext / SubAccountSwitcher read `GET /v1/me` behind `VITE_TENANCY_BACKEND=postgres` (branch `admin`).
- [x] Tenancy **writes** on the VPS (branch `admin`, ADMIN.md; AccessRequest, workspace data rights, BrandSettings, snapshots, customSchema, System Emails on branch `gaps-app-tenancy`):
  - [ ] user role / status changes, approve / suspend (`auth.js` team management; Team page, My Staff)
  - [ ] per sub-account role, permissions, "disabled in this sub-account" (`subaccount_access`), "only assigned data"
  - [ ] invitations: `SubAccountInvitations` (create, revoke, accept by token, max uses, expiry) and `AccessRequest`
  - [ ] own-profile edits (display name, photo, notifications, ui_theme, availability, signature; not privileged fields)
  - [ ] `ensureUserProfile` equivalent (first sign-in creates the profile / agency; maintenance and self-registration checks)
  - [ ] sub-account create (plan limit, `SubAccountCreateLock`), settings / business profile, delete / pause / restore
    (`billing/lifecycle.js`), call-recording settings
  - [ ] agency settings (owner-editable fields only; never status / billing_locked / referral_code)
  - [ ] billing locks derived on write (port of `billing/lockMarkers.js`: markers follow Agency.billing_locked /
    status and SubAccount.billing_locked / lifecycle_status), instead of being loaded from TenantLock
  - [ ] platform settings (maintenance mode, self-registration) for platform admins
  - [x] ApiKey (branch `opportunities`): `api_keys` table, `GET/POST /v1/agencies/:id/api-keys`, `.../:keyId/revoke`;
    public REST API `/v1/contacts`, `/v1/opportunities`, `/v1/pipelines` with the Firebase shapes; RateLimits in
    `rate_limits`. Plan check (`api_access` feature) not ported yet (billing is still on Firebase).
  - [x] BrandSettings, snapshots, data rights / account export (branch `gaps-app-tenancy`; agency deletion / login deletion not yet)
- [ ] Drop the unused `firebase-admin` dependency from `server/package.json` (left in to avoid lockfile conflicts
  with parallel branches).
- [ ] Invalidate the 30 s cache on tenancy writes once they run on the VPS (today a change applies within 30 s).

## Phase 5 detail: workflows (branch `workflows`)

Code: `server/migrations/201_workflows.sql`, `server/src/workflows/`, tests `server/test/workflows.test.js` (real
PostgreSQL), front end `src/lib/workflowsApiModel.js` / `workflowsApi.js` (`tests/workflows-backend.test.js`).

- **Same decisions as Firebase**: the pure engine (`functions/src/automation/engine.js`, `actions/flow.js`, `types.js`,
  `netGuard.js`, the pure part of `lib/templateRender.js`, helpers of `actions/contact.js`, `tasks.js`, `webhooks.js`)
  is vendored unchanged into `server/src/workflows/vendor/*.cjs` (only require paths differ). Trigger matching,
  conditions, the step program, waits, time windows, goals, formatter and webhook mapping are therefore identical.
  Re-copy those files when the Firebase engine changes.
- **Schema**: `automations` (the Automation document in `doc` + columns for status, owner, trigger_types, counters),
  `automation_versions`, `automation_secrets`, `automation_runs` (AutomationRun fields; the partial unique index
  `automation_runs_lock` is the AutomationLock), `automation_step_sends` (idempotency of external sends),
  `automation_state` (drip / round robin), `staff_notifications` (the bell), `crm_workflow_event()` for module events.
- **Flow**: outbox row -> handler `workflows` (in the outbox worker transaction: engine.detect*Events, wake-ups,
  matching, enrolment as a QUEUED run, NOTIFY `crm_workflows`) -> scheduler in the worker claims due runs
  (FOR UPDATE SKIP LOCKED + lease) and runs steps. A database step commits its CRM write and the next position in one
  transaction; an external step marks "sending", calls the provider with key `<run>:<node>:<seq>`, then commits.
  Lease lost -> recovered: continues when nothing was in flight; an in-flight send is repeated only through an
  idempotent service, otherwise the run fails with the Firebase "interrupted, use Retry" message.
- **Workflow writes** carry the outbox actor `{ type: "workflow", id, run_id, hops }`, read back as
  `automation_meta`: a workflow never re-triggers itself, chains stop at 5 hops, test runs trigger nothing.
- **Services** (`server/src/workflows/services.js`): `sms` (the conversations module registers it with
  `registerWorkflowService("sms", ...)`; until then SMS / WhatsApp steps fail "not set up"), `email` (the one email
  service of `server/src/email/service.js`, registered by the email module in the API and the worker: suppression
  list, quota, idempotency keys; no second SES path), `http` (public addresses only), `templates` (optional). Records
  by id come from one registry, `registerRecordLoader(collection, fn)` (Deal, Pipeline in `sources.js`, Appointment
  in the calendars module); contact-relative lookups from `registerRecordProvider`; row mappers `registerSource`.

Parity with Firebase (done / partial / missing):

| Trigger | Status | Note |
| --- | --- | --- |
| contact created / updated / field changed / status changed / tag added / removed / DND / assigned | done | contacts outbox |
| note added, task added | done | `activities` outbox (message.created; migration 102 folded contact_activities in) |
| note changed, task completed | done | `activities` outbox UPDATE rows (message.updated) |
| inbound message (reply, stop on response, wait for reply), call missed / completed | done | signed Twilio webhooks -> `activities` -> outbox message.* (server/test/integration.test.js) |
| opportunity created / stage / status / changed / assigned / deleted | done | deal.created / updated / deleted (derived deal.* topics skipped), deal + pipeline record providers; `opportunity_stale` sweep missing |
| appointment created / status changed, waits relative to an appointment | partial | engine + retarget ready; calendars module + record provider |
| form / survey submitted, Facebook / Instagram lead | done | form_submission.created, lead_ad.saved (302_public_intake.sql); staff notification email sent by the email dispatcher (events/formNotify.js) |
| payment received / refunded, order, invoice sent / paid, subscription, membership, documents, lead ads | partial | `form_submission` / `payment` / `invoice` / `subscription` rows or `crm_workflow_event()`; emitting modules not on the VPS yet |
| email opened / clicked / bounced | partial | `campaign_recipient` rows; workflow emails do not create tracked recipient rows yet |
| trigger link clicked | partial | `link_click` rows / `crm_workflow_event()`; the trackLink endpoint is not on the VPS |
| inbound webhook | done | `POST /v1/hooks/workflows/:id/:secret`, field mapping, external id, rate limit per process |
| birthday / custom date reminder | done | hourly sweep in the worker, deterministic ids |
| manual / bulk enroll, added from workflow | done | |
| scheduler, task due reminder, invoice overdue, review received | missing | `sweeps.js` not ported |

| Action / step | Status | Note |
| --- | --- | --- |
| add / remove tag, update field, assign (one / round robin), remove assignee, DND, note, task, formatter, goal, end workflow, drip | done | |
| add to / remove from workflow | done | hop guard |
| wait: duration, until, reply, link click, until event, time of day, contact date | done | appointment anchor needs the calendars provider |
| if / else, A/B split, go to, time window, stop on response, re-entry | done | |
| send SMS, send WhatsApp (free form) | done | conversations `sms` service: sender rules, message in `activities`, idempotent per key |
| send email | partial | SES, inline or `templates` service; no owner mailbox (Gmail / Outlook), no open / click tracking or unsubscribe link, no attachments, HTML templates rendered without the block builder |
| webhook (+ response mapping), Slack, Google Sheets | done | premium-action metering not ported; custom values not on the VPS |
| internal notification | done | in-app + email + SMS through the services |
| WhatsApp template, opportunity steps, review request, add to campaign, chat message, copy contact, custom value, AI, OTP, membership, invoice, document, create / find / delete contact | missing | the step fails with "isn't available on the VPS yet (<module>)" |
| test run, dry run | done / partial | dry-run previews are shorter than Firebase's |
| retry run, stop enrollment, owner transfer, webhook URL + rotate, versions | done | |
| staff notifications (bell) | done | email copies marked `pending` for the email module; SMS to the assignee on a reply missing |

To do before a sub-account's workflows cut over: the front-end builder / list / history reads and writes through
`workflowsApi.js` (only the callables are routed today), the conversations SMS service, the email decision (keys vs
web identity), and the missing modules above for the workflows that use them.

## Production readiness (branch `readiness`, DECISIONS.md #10)

- [x] Security review ([SECURITY.md](SECURITY.md)): route inventory test (`server/test/routes-authz.test.js`), account
  membership pre-check on every `/v1/accounts/:accountId` route, fastify 5.12.8 (audit clean), secrets redacted from
  logs, per-IP limit on public routes, CSP / nosniff / no-store, frame-ancestors for the staff app.
- [x] Load test on staging (405k contacts / 409k activities + 80k synthetic deals): [LOAD_TEST.md](LOAD_TEST.md); board
  query rewritten (`991_board_index.sql`).
- [x] Metering at the send sites (`server/src/billing/hooks.js`): SMS / MMS / WhatsApp (prepaid when platform-paid,
  released on refusal, refunded on failed / undelivered), inbound texts, call minutes, recordings, dialer call gate
  (Twilio `timeLimit`), emails (platform SES = billed unless `EMAIL_BILLING_ACCOUNT=customer`; account / security emails
  never). Documents / reviews / chat / AI agents send through the same paths. Premium workflow actions not metered yet.
- [x] Monitoring: health.sh queue / heartbeat checks + rate-limited SES alerts, `GET /v1/admin/status`, request ids,
  JSON logs (API + Caddy), log rotation (Docker daemon + logrotate).
- [x] Cutover: one runtime backend switch for every module (`backend_config`, `GET /v1/public/backend-config`,
  `src/lib/backendEnv.js`), freeze notice + 423 on writes, `deploy/vps/cutover.sh`, export `--sub-account` /
  `--since`, runbook [CUTOVER.md](CUTOVER.md), staging dry run for "Testing".
