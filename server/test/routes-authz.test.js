/**
 * Route authorization inventory. Enumerates EVERY route the API registers (app.routeList, filled by an onRoute hook in
 * buildApp) and asserts:
 *   1. every route answers 401 without credentials, unless it is in PUBLIC below (each entry names its own check);
 *   2. every signed-in /v1 route refuses a signed-in stranger (an active user of another agency) asking for this
 *      agency's sub-account / agency: 401 / 403 / 404, never 2xx, never 400 before the permission check, never 500;
 *      routes scoped to the caller themselves (SELF) are the only exception;
 *   3. the allowlists name only routes that exist (no stale entries).
 * A new route therefore fails this test until it either requires sign-in + a permission check or is added to PUBLIC
 * with a reviewed reason.
 */
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { startPg } from "./helpers/pg.js";
import { fakeIdentity } from "./helpers/fixtures.js";
import { seedTenancy } from "./helpers/tenancy.js";
import { buildApp } from "../src/app.js";

/** Reachable without a Firebase ID token. Value: how the route protects itself. */
const PUBLIC = {
  "GET /healthz": "liveness, no data",
  "GET /v1/public/backend-config": "which sub-accounts run on PostgreSQL (ids only), rate limited",
  "GET /metrics": "METRICS_TOKEN bearer; Caddy keeps it off the public site",
  "POST /v1/hooks/workflows/:automationId/:secret": "per-workflow secret in the URL (timing-safe), rate limited",
  "GET /v1/public/booking/:accountId/:slug": "public booking page (published calendars only)",
  "GET /v1/public/booking/:accountId/:slug/slots": "public booking page",
  "POST /v1/public/booking/:accountId/:slug/book": "public booking, rate limited",
  "GET /v1/public/appointments/:token": "signed manage link",
  "GET /v1/public/appointments/:token/slots": "signed manage link",
  "POST /v1/public/appointments/:token/reschedule": "signed manage link",
  "POST /v1/public/appointments/:token/cancel": "signed manage link",
  "GET /v1/calendar-oauth/callback": "OAuth state signed by the API",
  "GET /v1/files/*": "public prefixes only; private files need a signature, a bearer token or the file-session cookie",
  "GET /t/o/:file": "open pixel (signed recipient id)",
  "GET /t/c/:rid/:n": "click redirect (signed recipient id, only stored links)",
  "POST /hooks/ses-events": "SNS signature + topic allowlist",
  "GET /hooks/mailbox/:provider/callback": "OAuth state signed by the API",
  "POST /v1/public/payments": "pay-page token",
  "POST /webhooks/sms-inbound": "Twilio signature",
  "POST /webhooks/sms-status": "Twilio signature",
  "POST /webhooks/message-status": "Twilio signature",
  "POST /webhooks/voice-outbound": "Twilio signature",
  "POST /webhooks/outbound-call-status": "Twilio signature",
  "POST /webhooks/voice-inbound": "Twilio signature",
  "POST /webhooks/voicemail-greeting": "Twilio signature",
  "POST /webhooks/voicemail-recorded": "Twilio signature",
  "POST /webhooks/recording-status": "Twilio signature",
  "GET /webhooks/recording-notice": "Twilio signature",
  "POST /webhooks/recording-notice": "Twilio signature",
  "GET /unsubscribe/:token": "signed unsubscribe token",
  "POST /unsubscribe/:token": "signed unsubscribe token (RFC 8058)",
  "POST /v1/hooks/payments/razorpay": "Razorpay signature on the raw body",
  "GET /v1/accounts/:accountId/stream": "60 s HMAC stream ticket + guard() for the ticket's user",
  "GET /v1/contacts": "public REST API: agency API key",
  "GET /v1/contacts/:id": "public REST API: agency API key",
  "POST /v1/contacts": "public REST API: agency API key",
  "PATCH /v1/contacts/:id": "public REST API: agency API key",
  "GET /v1/opportunities": "public REST API: agency API key",
  "GET /v1/opportunities/:id": "public REST API: agency API key",
  "POST /v1/opportunities": "public REST API: agency API key",
  "PATCH /v1/opportunities/:id": "public REST API: agency API key",
  "DELETE /v1/opportunities/:id": "public REST API: agency API key",
  "GET /v1/pipelines": "public REST API: agency API key",
  "GET /v1/appointments": "public REST API: agency API key",
  "GET /sitesPublic/form": "published form definition",
  "GET /submitForm": "method guard",
  "POST /submitForm": "honeypot, fill-time trap, 6/min per IP, 120/min per form",
  "GET /hooks/meta/leadgen": "Meta verify token",
  "POST /hooks/meta/leadgen": "X-Hub-Signature-256",
  "GET /sitesPublic/page": "published pages only",
  "POST /sitesPublic/track": "page views, rate limited",
  "GET /sitesPublic/sitemap.xml": "published pages only",
  "GET /sitesPublic/domain-check": "Caddy on-demand TLS ask (verified domains only)",
  "GET /s/:accountId/:site/sitemap.xml": "published pages only",
  "GET /s/:accountId/:site": "published pages only",
  "GET /s/:accountId/:site/:page": "published pages only",
  "GET /sites-host/*": "published pages on verified custom domains",
  "GET /membersPublic/:accountId/info": "portal branding only",
  "POST /membersPublic/:accountId/claim": "Firebase email-link token checked inside",
  "GET /v1/portal/:accountId/session": "member portal: Firebase token of the member checked inside",
  "POST /v1/portal/:accountId/lessons/:lessonId/complete": "member portal: Firebase token of the member checked inside",
};

/** Signed in, scoped to the caller (their own profile / agency / mailboxes); a stranger may get 2xx for THEIR data. */
const SELF = {
  "GET /v1/me": "own profile",
  "GET /v1/mailboxes": "own mailboxes",
  "POST /v1/mailboxes/:provider/connect": "own mailbox",
  "DELETE /v1/mailboxes/:id": "own mailbox (by owner uid)",
  "POST /v1/callables/access": "own agency's plan access (agencyId from the profile unless platform admin)",
  "POST /v1/callables/billing": "own agency billing (agencyId from the profile unless platform admin)",
  "POST /v1/files/session": "file-session cookie for the caller",
  "POST /v1/files/sign": "signs only paths the caller can read (checked per path)",
  "POST /v1/stream-tickets": "guard() on body.accountId",
  "GET /v1/jobs/:jobId": "guard() on the job's sub-account",
  "POST /v1/callables/paymentsHub": "guard() on data.accountId",
  "POST /v1/callables/createPaymentLinkForContact": "guard() on data.accountId",
};

const PARAMS = { accountId: "S1", agencyId: "A1", key: "A1", id: "x1", "*": "accounts/S1/private/x.txt" };
const fill = (url) => url.replace(/:(\w+)/g, (_, k) => PARAMS[k] ?? "x1").replace(/\*$/, PARAMS["*"]);

let db;
let app;

before(async () => {
  db = await startPg();
  await seedTenancy(db.pool);
  app = buildApp({ pool: db.pool, identity: fakeIdentity({ locks: {}, maintenance: false }), hub: null, config: { logger: false, streamSecret: "test-secret", corsOrigins: [] } });
  await app.ready();
});
after(async () => {
  await app?.close();
  await db?.stop();
});

const hit = (method, url, headers = {}) => app.inject({ method, url, headers: { ...headers, ...(["POST", "PATCH", "PUT"].includes(method) ? { "content-type": "application/json" } : {}) }, ...(["POST", "PATCH", "PUT"].includes(method) ? { payload: "{}" } : {}) });
const key = (r) => `${r.method} ${r.url}`;

test("the route list is complete and the allowlists are not stale", () => {
  const all = new Set(app.routeList.map(key));
  assert.ok(all.size > 250, `only ${all.size} routes registered`);
  for (const k of [...Object.keys(PUBLIC), ...Object.keys(SELF)]) assert.ok(all.has(k), `allowlist names a route that does not exist: ${k}`);
});

test("every non-public route answers 401 without credentials", async () => {
  const bad = [];
  for (const r of app.routeList) {
    if (PUBLIC[key(r)] || r.method === "OPTIONS") continue;
    const res = await hit(r.method, fill(r.url));
    if (res.statusCode !== 401) bad.push(`${key(r)} -> ${res.statusCode}`);
  }
  assert.deepEqual(bad, [], `routes reachable without sign-in:\n${bad.join("\n")}`);
});

test("every signed-in /v1 route refuses a stranger from another agency (permission check before input checks)", async () => {
  const bad = [];
  for (const r of app.routeList) {
    const k = key(r);
    if (PUBLIC[k] || SELF[k] || r.method === "OPTIONS" || !r.url.startsWith("/v1/")) continue;
    const res = await hit(r.method, fill(r.url), { authorization: "Bearer tok:outsider" });
    if (![401, 403, 404].includes(res.statusCode)) bad.push(`${k} -> ${res.statusCode} ${res.body.slice(0, 120)}`);
  }
  assert.deepEqual(bad, [], `routes without a permission check for a stranger:\n${bad.join("\n")}`);
});

test("public routes never fail with a server error on an empty request (503 = not configured here)", async () => {
  const bad = [];
  for (const k of Object.keys(PUBLIC)) {
    const [method, url] = k.split(" ");
    const res = await hit(method, fill(url));
    if (res.statusCode >= 500 && res.statusCode !== 503) bad.push(`${k} -> ${res.statusCode} ${res.body.slice(0, 120)}`);
  }
  assert.deepEqual(bad, [], bad.join("\n"));
});
