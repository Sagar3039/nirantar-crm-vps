# VPS API security review (2026-11-29, branch `readiness`)

Scope: `server/` (Fastify API + worker), `deploy/vps/` (Caddy, compose, scripts). Method: route inventory test,
code reading per area, `npm audit`. Firebase is not touched.

## Findings and fixes

| # | Area | Finding | Fix / status |
| --- | --- | --- | --- |
| 1 | Authorization | 15 account routes validated their input before the permission check (a stranger got `400 "A note needs text"` instead of 403). No data leaked, but the order was wrong and nothing stopped a future route from forgetting `guard()`. | `preHandler` in the `/v1` scope: every `/v1/accounts/:accountId/...` route first checks *active user + access to that sub-account* (cached 30 s), then the route's own `guard()` checks the module permission. Exempt: `GET /v1/accounts/:id` (wider read rule) and `/v1/portal/*` (members). |
| 2 | Authorization | No inventory of routes. | `server/test/routes-authz.test.js` enumerates every registered route (onRoute hook, `app.routeList`): 401 without credentials unless in `PUBLIC` (each entry says how it protects itself); a signed-in stranger from another agency gets 401/403/404 on every `/v1` route unless in `SELF` (caller-scoped); allowlists may not name missing routes; public routes never 500. every route incl. the admin, apps and Meta / WhatsApp / social modules (Meta and WhatsApp webhooks: X-Hub-Signature-256; OAuth redirects: signed state; invite links: random tokens). |
| 3 | Dependencies | `npm audit`: fastify <=5.12.4 (high: 10 advisories incl. encapsulated not-found auth bypass, content-type validation bypass, `request.host` spoofing); uuid via the unused `firebase-admin`. | fastify **5.12.8**, `firebase-admin` removed (unused since DECISIONS.md #8). `npm audit`: 0 vulnerabilities. |
| 4 | Secrets in logs | Request URLs are logged: workflow hook secrets (`/v1/hooks/workflows/:id/:secret`), stream tickets, file signatures, unsubscribe / appointment tokens. | pino `req` serializer redacts them (`lib/httpSecurity.js redactUrl`); `authorization` and `cookie` headers redacted. |
| 5 | Rate limits | Public routes had per-route limits only on some (forms, booking, members, pay page, hooks). Open pixel / click / unsubscribe / sites / appointment links / invite preview had none. | Per-IP limit per API process (300 / min, `PUBLIC_IP_LIMIT_PER_MINUTE`) on all anonymous public prefixes, on top of the route limits. Signed provider webhooks (Twilio, SES, Razorpay, Meta) are not limited (Twilio bursts). |
| 6 | Client IP | `clientIp` trusted the first `X-Forwarded-For` entry. Safe only because Caddy (>=2.5) drops untrusted incoming XFF. | Prefers `X-Real-IP` that Caddy sets from `{remote_host}`; the API port is never published (compose `expose` only). |
| 7 | Headers | API JSON had no CSP / nosniff; the signed-in app could be framed by any site (Firebase Hosting only protected the marketing pages). | API: `X-Content-Type-Options: nosniff`, `Content-Security-Policy: default-src 'none'; frame-ancestors 'none'` on non-HTML answers (routes that render HTML / files keep their own CSP), `Cache-Control: no-store` on signed-in answers. Caddy: staff screens get `X-Frame-Options SAMEORIGIN` + `frame-ancestors 'self'; object-src 'none'; base-uri 'self'`; embeddable visitor pages (forms, booking, pay, widgets, sites) unchanged. HSTS was already set (1 year). A full script CSP for the Vite app is not enforced yet (Firebase, Google, Twilio, Razorpay, Maps origins need a report-only phase first). |
| 8 | Request ids | none | `X-Request-Id` from Caddy (`{http.request.uuid}`) is the pino `reqId` of every API log line and is echoed in the answer; Caddy logs JSON. |
| 9 | SQL injection | Reviewed every query with string building: values are always `$n` parameters; dynamic identifiers (sort columns, table names, SET lists) come from fixed maps (`SORTS`, `TABLE`, `CONTENT`, column lists), `LIMIT` values are clamped numbers. | No change needed. |
| 10 | SSRF | Workflow webhook / Slack / Sheets steps use the vendored `netGuard` (public addresses only incl. IPv6 / mapped forms, pinned IP against DNS rebinding, no redirects, 10 s, 256 kB). SNS certificate / confirm URLs are checked against the AWS SNS host pattern, `redirect: manual`. Calendar / mailbox / lead-ads / Razorpay calls go to fixed provider hosts. MMS media must be this tenant's own files (`cleanAttachments`). | No change needed. |
| 11 | Webhook signatures | Twilio (HMAC-SHA1 over PUBLIC_BASE_URL + path, timing-safe, per Twilio account token, account scope checks), SES/SNS (signature + topic allowlist + account), Razorpay (raw body), Meta (X-Hub-Signature-256), workflow hooks (secret, timing-safe). | No change needed. |
| 12 | File uploads | Size / type limits from storage.rules, content sniff vs declared type, path normalisation (no `..`, no absolute), risky types served as downloads with a sandbox CSP, private files need a 15-min HMAC signature / token / session cookie. | No change needed. |
| 13 | CORS | Only `CORS_ORIGINS` for the app; `*` only for the public widget / API paths that never use cookies. | `backend-config` added to the public list (custom-domain pages read it). |
| 14 | Secrets handling | No secrets in git; `/etc/nirantar/*.env` mode 600; Twilio / lead-ads tokens sealed with AES-256-GCM (`CREDENTIALS_KEY`). **Open:** staging-api.env still holds static `AWS_ACCESS_KEY_ID` / `AWS_SECRET_ACCESS_KEY` (memory note: rotate the exposed key, move to the keyless role). | Owner action. |
| 15 | Test sign-in | Load tests need tokens without a Google credential. | `STAGING_TEST_AUTH_SECRET` (`server/src/auth/stagingTestAuth.js`): HMAC tokens, max 24 h, only uids in `STAGING_TEST_AUTH_UIDS`; refused (stays off, logged) when `NODE_ENV=production`, when the database is `nirantar`, or the secret is short. Staging containers now run `NODE_ENV=staging`. |

## Not covered / follow-ups

- Script CSP for the app: **report-only phase running** (branch `gaps-app`). Caddy sends the staff screens a
  `Content-Security-Policy-Report-Only` policy (script / style / font / img / connect / frame sources for Firebase Auth,
  Firestore / Functions while they are still used, Twilio, Razorpay, Google Maps / Drive, GTM, Facebook SDK, video
  embeds) with `report-uri` + `Reporting-Endpoints` -> `POST /api/v1/public/csp-report` (`server/src/ops/csp.js`, per-IP
  limit of `/v1/public`, 32 kB; legacy `application/csp-report` and Reporting API `application/reports+json`). Reports
  are folded into `csp_reports` (994_csp_reports.sql): one row per directive + blocked origin + page path (ids folded to
  `:id`) + script origin, with a count; query strings, URL paths of blocked resources and personal data are dropped,
  at most 5,000 kinds. Platform admins read the top 200 at `GET /api/v1/admin/csp-reports`. To enforce: once the
  reports are clean for a few weeks, rename the header to `Content-Security-Policy` (merging the `frame-ancestors`
  line). Subresource Integrity for third-party scripts is still open.
- The per-IP and per-sub-account send limits are per API process (one API container today; two during a rollout).
- `trustProxy: true` relies on the API being reachable only through Caddy (it is: no published port).
- Premium workflow action metering (Firebase `chargePremiumAction`) is not ported.
