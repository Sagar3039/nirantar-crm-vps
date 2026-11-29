# Sites, funnels and memberships on the VPS

Branch `sites`. Port of `functions/src/sites/*` (publishSite, unpublishSite, sitesPublic, onSiteWritten) and
`functions/src/growth/memberships.js` + `memberImport.js`. Code: `server/src/sites/`, `server/src/memberships/`,
migrations `701_sites.sql`, `702_memberships.sql`, tests `server/test/sites.test.js`, `server/test/memberships.test.js`,
importer steps `sites`, `memberships` (`migration/importer/lib/sites.mjs`), front end behind
`VITE_SITES_BACKEND=postgres` / `VITE_MEMBERSHIPS_BACKEND=postgres` (`src/lib/sitesApi*.js`, `tests/sites-backend.test.js`).

## Sites and funnels

**Storage.** `sites` (the builder document: draft `pages`, `theme`, `domain`, unknown fields in `data`, `version`),
`site_versions` (new: a copy on every save / publish / restore; the newest 50 saves per site plus every publish),
`site_pages` (published, sanitised snapshots + counters; `site_page_daily` per day), `site_slugs` (the `/s/<account>/<slug>`
index), `site_domains` (custom-domain claims and their verification), `site_visits` (one view / conversion per page and
session, pruned after 30 days by the worker), `url_redirects` (Settings > URL Redirects). Sanitising, slugs and SEO markup
are the Firebase files vendored unchanged (`server/src/sites/vendor/blocks.cjs`, `seo.cjs`).

**Builder API** (`/v1/accounts/:a/...`, permissions as firestore.rules: Site = module `general`, publish and forms =
`sites`, redirects = `account_tools` + the "domains" box): `sites` list / create / get / PATCH (If-Match version) /
delete / duplicate / publish / unpublish / versions (+ restore) / pages (counters, daily) / `domain/verify`;
`site-pages`, `site-domains/:domain`; `forms` CRUD + `forms/:id/submissions`; `custom-fields`; `url-redirects` CRUD.

**Rendering: server-side, from the database (no static files).** `GET /s/:account/:site[/:page]` answers the web
release's `app.html` with the page's title, description, canonical, robots, Open Graph / Twitter tags, JSON-LD (FAQ
included), a `<noscript>` text copy and the page data inline (the React `PublicSitePage` takes over, no second request).
The shell comes from `SITES_SHELL_FILE` or is fetched from `SITES_SHELL_URL` (default `<origin>/app.html`) with ETag
revalidation, so a web release is picked up at once. Sitemaps: `/s/:a/:site/sitemap.xml`. `GET /sitesPublic/page` and
`POST /sitesPublic/track` keep the Firebase shapes (`VITE_SITES_API_BASE=https://<host>/api` points the public pages
at the VPS). Agency tracking code is never inlined by the server; the app adds it on customer domains only, as before.

**Custom domains.** Publishing claims the site's domain (as Firebase). `POST .../sites/:id/domain/verify` checks DNS:
verified when an A / AAAA answer is one of `SITES_DOMAIN_TARGETS` (this server). Caddy (`deploy/vps/caddy/Caddyfile`):
`on_demand_tls { ask http://api:8080/sitesPublic/domain-check }` issues a certificate only for verified site domains; the
catch-all `https://` block serves the web release's files (`/assets/*`, `/widget/*`) and rewrites every other path to
`/sites-host/...` on the API, which renders the page for the visitor's host with canonical links on that domain, real
301 / 302 URL redirects, `robots.txt` and `sitemap.xml`. `/api/sitesPublic/*` and `/api/submitForm` work same-origin.
Domains loaded from Firebase keep `verified`; they get a certificate once their DNS points here (owner / customer DNS
change at cutover).

**Tracking.** Views: `POST /sitesPublic/track` (60 per minute per IP, once per page and session). Conversions: a form
submission made on a site page (`page.site_id / page_id` + the visitor's `sessionId`) counts once per page and browser
session, in the `/submitForm` transaction (savepoint: never fails the submission), as Firebase's submitForm does; no
session id = no conversion (as there).

**Domain re-verification** (`sweepDomains`, worker every 15 minutes, 993_site_domain_checks.sql): pending claims are
re-checked every 15 minutes for 2 days, then every 6 hours up to 30 days, and become verified by themselves once DNS
answers one of `SITES_DOMAIN_TARGETS`; verified domains are re-checked daily (`last_check_error` shows a moved DNS).
A domain verified on the VPS (`vps_verified_at`) that points elsewhere on 7 daily checks in a row is unverified;
domains that came verified from Firebase are never unverified by the sweep (their DNS still points at Firebase Hosting
until cutover). Lookup timeouts never count as a miss. The editor (VPS flag) lists A / AAAA records to the server's
addresses (from `GET .../site-domains/:domain` `targets`), the last check's problem and a "Check now" button.

**Forms embed.** Form blocks keep using `/submitForm` and `/sitesPublic/form` (`server/src/routes/publicForms.js`);
the form builder's writes are on the VPS too (`forms` routes).

## Memberships

**Storage.** `courses`, `course_modules`, `lessons` (drip_days), `offers`, `members` (one per sub-account and e-mail,
id `m_<sha>` like Firebase), `member_access` (one grant per member and offer, history, payments, welcome e-mail state),
`lesson_progress`.

**Access without the `member_of` claim** (DECISIONS.md #9: login stays on Firebase Auth, no credential on the VPS).
The portal signs in with Firebase email links exactly as today. The API accepts the member's Firebase ID token and
decides from PostgreSQL: the token's e-mail must be verified (`email_verified`, true after an email-link or Google /
Apple sign-in) and be an active member of the sub-account; the uid is bound on the first visit (re-bound when the same
proven address comes back under a new Firebase user). No Auth users are created and no claims are set. Revoking is
immediate (no stale claim in a token).

**E-mails** (SES, `server/src/workflows/ses.js` / the email module's service): a new grant queues its welcome e-mail
(`welcome_email.status = pending`), the worker handler `membership_welcome` sends it after commit, once
(`AUTOMATED_SENDS=off` -> recorded as failed, nothing sent). Login reminders (staff "Resend login", 3 per member per
hour; a known member claiming a free offer again) are sent directly. E-mails carry the portal URL; the VPS never mints a
sign-in link: on the portal, "e-mail me a link" calls Firebase Auth `sendSignInLinkToEmail` (Firebase sends it).

**API.** Staff `/v1/accounts/:a/memberships/...`: content CRUD + drag-and-drop order + delete with progress, lesson
count, offers (saveOffer validation ported), grants of an offer, members (cursor list, search, lookup, grants, detail),
grant, revoke, resend login, stats, `POST /v1/accounts/:a/jobs/members-imports` (rows / commit / cancel through the
generic job routes; each chunk one transaction: grants, contacts, welcome queue marks, workflow events and counters).
Member: `GET /v1/portal/:a/session` (courses, modules, lessons, drip locks with unlock dates, progress),
`POST /v1/portal/:a/lessons/:id/complete`. Public: `GET /membersPublic/:a/info`, `POST /membersPublic/:a/claim`
(20 / min per account, 10 / h per IP, 3 / h per e-mail; same answer for revoked members).

**Workflow triggers** `membership_access_granted / _revoked / _lesson_completed / _course_completed` are written with
`crm_workflow_event()` in the same transaction as the change (vendored `engine.membershipEvent`).

**Interfaces to other modules** (`server/src/memberships/repo.js` `setMembershipHooks`, `server/src/lib/fileUrls.js`):
- billing (`602_payments.sql`): the worker handler `membership_payments` consumes the outbox rows billing's triggers
  write for `pay_transactions` (`payment.*`) and `pay_subscriptions` (`subscription.*`): a succeeded payment-link
  payment grants the offers on that link (test-mode only when the offer allows it), refunded / disputed / cancelled
  revokes what it paid for unless staff granted it by hand. A paid offer's link is checked against `pay_links`
  (`hooks.payLink`, also the portal's "buy" cards). `hooks.planAllows(db, accountId)` is the plan gate: allowed until
  billing registers its entitlement check (`memberships` module of the plan).
- files: lesson files, videos and course covers go through the files module (`server/src/files`): public / link objects
  as stable URLs, private objects of the same sub-account as signed links (at least 1 h), anything else dropped.

## Parity gaps (known)

- Welcome / login e-mails use the platform SES sender with the sub-account's name, not the tenant's own e-mail settings;
  no one-time sign-in link inside the e-mail (the member asks the portal for one; Firebase sends it).
- Paid offers: no staff notification / `membership_grant_error` on the PayTransaction when a paid grant fails (logged);
  the plan gate (memberships in the plan) is a hook billing has not registered yet.
- Legacy `Membership` documents and `SiteVisit` / `MemberClaim` are not loaded; site templates, the calendar block's
  calendar list and the chat widget stay on their own modules' flags.
- Live updates (`src/lib/liveUpdates.js`): the Sites list (site / form events) and Memberships (member /
  member_access: totals + first page of members) reload from the SSE stream; the open site editor itself does not
  (it would overwrite unsaved edits), and courses / offers have no outbox rows.
