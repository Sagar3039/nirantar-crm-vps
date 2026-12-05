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
  "POST /v1/public/csp-report": "browser CSP reports: folded counts of origins / page paths only, per-IP limit, 32 kB",
  "POST /v1/callables/getSubAccountInvite": "invite preview by its random token, rate limited",
  "POST /v1/callables/getPlatformStatus": "maintenance banner / legal links only",
  "POST /v1/callables/authConfig": "which sign-in methods exist (booleans only)",
  "POST /v1/callables/sendOtp": "sign-in code to a typed phone / address; same answer with or without an account, per-IP and per-target limits",
  "POST /v1/callables/verifyOtp": "redeems a one-time code (5 tries, lockout, per-IP limit) for a sign-in token",
  "POST /v1/callables/passwordReset": "reset by one-time code (same limits); options / self need a sign-in",
  "POST /v1/callables/requestPasswordReset": "reset link e-mailed to the login's own address, same answer for unknown addresses, rate limited",
  "GET /v1/public/documents/:op": "document signing: per-recipient signing token",
  "POST /v1/public/documents/:op": "document signing: per-recipient signing token",
  "GET /v1/public/reviews/:accountId/:file": "review widget: widget token",
  "GET /v1/public/chat/:op": "website chat: visitor session token",
  "POST /v1/public/chat/:op": "website chat: visitor session token",
  "GET /v1/public/chat/messages": "website chat: visitor session token",
  "GET /hooks/meta": "Meta webhook verify token",
  "POST /hooks/meta": "Meta X-Hub-Signature-256 (app secret)",
  "GET /hooks/whatsapp": "WhatsApp Cloud webhook verify token",
  "POST /hooks/whatsapp": "WhatsApp Cloud X-Hub-Signature-256",
  "GET /hooks/meta/oauth": "Facebook Login redirect: OAuth state signed by the API",
  "GET /hooks/social/oauth": "Social Planner OAuth redirect: signed state",
  "POST /v1/public/social/invite": "Social Planner client invite: random invite token",
  "GET /metrics": "METRICS_TOKEN bearer; Caddy keeps it off the public site",
  "GET /v1/public/recordings/:sid/audio": "recording audio: 5-minute HMAC-signed link minted for one signed-in person (canAccessRecordings)",
  "GET /v1/hooks/links/:key": "trigger link redirect: public by design (the link is in sent messages); counts clicks only",
  "GET /v1/public/countdown-timers/:id": "countdown timer embed (iframe on customers' pages): public by design, shows only the title, deadline and expiry link",
  "POST /v1/hooks/msg91": "MSG91 delivery reports: per-sub-account webhook token (constant-time hash check)",
  "GET /v1/hooks/msg91": "MSG91 delivery reports: per-sub-account webhook token (constant-time hash check)",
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
  "POST /hooks/ses-inbound": "SES receiving: SNS signature + the one inbound topic (SES_INBOUND_TOPIC_ARN)",
  "POST /hooks/email-inbound": "SendGrid Inbound Parse: ?key= (INBOUND_EMAIL_WEBHOOK_KEY), only reply+<token> routes",
  "POST /hooks/sendgrid-events": "SendGrid Signed Event Webhook (ECDSA over timestamp + body)",
  "GET /v1/media-zips/:id": "Media Storage zip: 1-hour HMAC-signed link minted for one signed-in member of the sub-account",
  "GET /hooks/mailbox/:provider/callback": "OAuth state signed by the API",
  "GET /hooks/mailbox/callback": "OAuth state signed by the API (one redirect URI; provider from the state row)",
  "GET /hooks/media/callback": "Media Storage Drive / Canva consent: single-use random OAuth state row (10 min), PKCE",
  "GET /v1/public/system-health": "status page: database up / down only",
  "POST /v1/public/client-errors": "browser error reports: logged only, 30/min per IP, 32 kB",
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
  "POST /webhooks/voice-route-next": "Twilio signature + account scope",
  "POST /webhooks/voice-ivr": "Twilio signature + account scope",
  "POST /webhooks/call-whisper": "Twilio signature (unsigned: empty TwiML, no data)",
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
  "GET /v1/platform-notices": "live maintenance notices only (title, message, window); no personal data",
  "GET /v1/pm/open": "email open pixel: HMAC-signed message id checked inside, always a 1x1 GIF",
  "GET /v1/unsubscribe/platform": "HMAC-signed unsubscribe token checked inside",
  "POST /v1/unsubscribe/platform": "HMAC-signed unsubscribe token checked inside (one-click List-Unsubscribe)",
};

/** Signed in, scoped to the caller (their own profile / agency / mailboxes); a stranger may get 2xx for THEIR data. */
const SELF = {
  "GET /v1/me": "own profile",
  "GET /v1/me/running-bulk-actions": "own running bulk actions (created_by_uid = caller), only in sub-accounts the caller can open",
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
  "POST /v1/callables/ensureUserProfile": "creates / reads the caller's own profile",
  "POST /v1/callables/bootstrapFirstAdmin": "the very first platform admin; refused once one exists",
  "POST /v1/callables/linkPhoneNumber": "the caller's own login and profile",
  "POST /v1/callables/authEmail": "the caller's own login (confirm / change address, security notice)",
  "POST /v1/callables/revokeMySessions": "the caller's own sessions",
  "POST /v1/callables/pushDevice": "the caller's own browsers",
  "GET /v1/tenancy/sub-accounts": "only sub-accounts the caller may read (firestore.rules read rule)",
  "GET /v1/tenancy/agencies": "own agency; all for platform admins",
  "POST /v1/callables/support": "the caller's own support requests (admin_* actions: platform admins only)",
  "POST /v1/callables/ideas": "the suggestions board: the caller's own posts / votes (admin_* actions: platform admins only)",
  "POST /v1/callables/listAgencies": "agencies the caller may see (own agency; all for platform admins)",
  "POST /v1/callables/acceptSubAccountInvite": "the caller accepts an invite by its token",
  "PATCH /v1/me/profile": "own profile (non-privileged fields)",
  "GET /v1/notifications": "own bell",
  "GET /v1/notifications/unread": "own bell",
  "POST /v1/notifications/read": "own bell",
  "POST /v1/notifications/read-all": "own bell",
  "POST /v1/notifications/delete": "own bell",
  "POST /v1/callables/requestAccess": "the caller asks for themselves (sub-account membership checked when one is named)",
  "POST /v1/callables/resolveAccessRequest": "only requests sent to the caller (recipients), re-checked against the sub-account",
  "GET /v1/access-requests": "pending requests sent to the caller",
  "POST /v1/callables/listMailboxConnections": "own mailboxes",
  "POST /v1/callables/startMailboxOAuth": "own mailbox",
  "POST /v1/callables/setDefaultMailbox": "own mailboxes",
  "POST /v1/callables/disconnectMailbox": "own mailbox",
  "POST /v1/callables/listTwilioStatuses": "agency owners: their own agency's Twilio statuses only (platform admins: any)",
  "POST /v1/me/uploads": "own profile photo under users/<uid>/",
  "GET /v1/me/quick-notes": "own Quick Notes",
  "POST /v1/me/quick-notes": "own Quick Notes",
  "PATCH /v1/me/quick-notes/:id": "own Quick Notes (owner_uid = caller)",
  "DELETE /v1/me/quick-notes/:id": "own Quick Notes (owner_uid = caller)",
  "GET /v1/me/platform-messages": "own platform pop-ups / highlights (user_id = caller)",
  "POST /v1/me/platform-messages/:id/seen": "own platform message (user_id = caller)",
  "POST /v1/me/platform-messages/:id/dismiss": "own platform message (user_id = caller)",
  "POST /v1/me/platform-messages/:id/click": "own platform message (user_id = caller)",
  "GET /v1/me/notification-preferences": "own platform message preferences",
  "PUT /v1/me/notification-preferences": "own platform message preferences",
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

// Callables take the sub-account / agency in the body (the Firebase callable data): name this agency's.
// Action dispatchers check the action name first (not a permission question): give each a real one.
const ACTION = { subAccountContact: "options", customSchema: "save_value", accountDeletion: "workspace_status", exportAccountData: "status", snapshots: "list", mediaLibrary: "status" };
const OP = { socialPlanner: "status" };
const bodyFor = (url) => {
  if (!url.startsWith("/v1/callables/")) return "{}";
  const name = url.slice("/v1/callables/".length);
  return JSON.stringify({ accountId: "S1", agencyId: "A1", subAccountId: "S1", token: "x1", uid: "x1", inviteId: "x1", action: ACTION[name] || "get", op: OP[name] || "get" });
};
const hit = (method, url, headers = {}) => app.inject({ method, url, headers: { ...headers, ...(["POST", "PATCH", "PUT"].includes(method) ? { "content-type": "application/json" } : {}) }, ...(["POST", "PATCH", "PUT"].includes(method) ? { payload: bodyFor(url) } : {}) });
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
