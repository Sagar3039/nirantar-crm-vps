/**
 * Firebase-zero ports (docs/vps/FIREBASE_ZERO.md): the mailbox callables + OAuth callback, the agency Twilio callables,
 * platformEmail, profile photo uploads, the status page check and browser error reports.
 */
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { startPg } from "./helpers/pg.js";
import { fakeIdentity, auth } from "./helpers/fixtures.js";
import { seedTenancy } from "./helpers/tenancy.js";
import { buildApp } from "../src/app.js";
import { mailboxConfig } from "../src/email/mailbox.js";
import { createFakeTransport } from "../src/email/transport.js";
import { createSecretBox } from "../src/lib/secretBox.js";

const KEY = "22".repeat(32);
const hex = (n, len = 32) => n.toString(16).padStart(len, "0");
const AC = `AC${hex(7)}`;
const json = (status, body) => ({ ok: status < 400, status, headers: { get: () => "application/json" }, json: async () => body, text: async () => JSON.stringify(body) });

const oauthCalls = [];
async function mailboxFetch(url, opts = {}) {
  oauthCalls.push({ url, opts });
  if (url.includes("oauth2.googleapis.com/token")) return json(200, { access_token: "at-1", refresh_token: "rt-1", expires_in: 3600, scope: "openid email https://www.googleapis.com/auth/gmail.send" });
  if (url.includes("gmail.googleapis.com")) return json(200, { emailAddress: "Me@Gmail.test" });
  if (url.includes("oauth2.googleapis.com/revoke")) return json(200, {});
  return json(404, {});
}
const twilioCalls = [];
async function twilioFetch(url, opts = {}) {
  twilioCalls.push({ url, method: opts.method });
  if (/\/Accounts\/AC\w+\.json$/.test(url)) return json(200, { sid: AC, status: "active" });
  if (/IncomingPhoneNumbers\.json/.test(url)) return json(200, { incoming_phone_numbers: [{ sid: `PN${hex(1)}`, phone_number: "+15550001234", friendly_name: "Main" }] });
  return json(404, { message: "not here" });
}

const env = {
  GOOGLE_OAUTH_CLIENT_ID: "gid", GOOGLE_OAUTH_CLIENT_SECRET: "gsecret", CREDENTIALS_KEY: KEY,
  PUBLIC_API_URL: "https://crm.example.test/api", CORS_ORIGINS: "https://crm.example.test",
};
const transport = createFakeTransport();
let db;
let app;
let filesDir;

before(async () => {
  db = await startPg();
  await seedTenancy(db.pool);
  filesDir = mkdtempSync(join(tmpdir(), "fz-files-"));
  app = buildApp({
    pool: db.pool, identity: fakeIdentity({ locks: {}, maintenance: false }), hub: null,
    config: {
      logger: false, streamSecret: "s", corsOrigins: [], credentialsKey: KEY, publicBaseUrl: "https://crm.example.test", twilioFetch,
      mailbox: mailboxConfig(env), mailboxFetch, emailTransport: transport,
      files: { dir: filesDir, secret: "files-secret", publicApiUrl: "https://crm.example.test/api" },
    },
  });
  await app.ready();
});
after(async () => {
  await app?.close();
  await db?.stop();
  rmSync(filesDir, { recursive: true, force: true });
});

const call = (name, uid, body = {}) => app.inject({ method: "POST", url: `/v1/callables/${name}`, headers: { ...auth(uid), "content-type": "application/json" }, payload: JSON.stringify(body) });

/* ---- mailboxes ------------------------------------------------------------------------------------------------- */

test("mailbox callables: list, start, callback (shared redirect URI), default, disconnect", async () => {
  let r = await call("listMailboxConnections", "staff");
  assert.equal(r.statusCode, 200, r.body);
  assert.deepEqual(r.json(), { connections: [], configured: { google: true, microsoft: false } });

  r = await call("startMailboxOAuth", "staff", { provider: "google", returnUrl: "https://evil.test/x" });
  assert.equal(r.statusCode, 400, "only the app's own origins");
  r = await call("startMailboxOAuth", "staff", { provider: "microsoft", returnUrl: "https://crm.example.test/settings" });
  assert.equal(r.statusCode, 412, "Outlook not configured");
  r = await call("startMailboxOAuth", "staff", { provider: "google", returnUrl: "https://crm.example.test/settings?tab=email#x" });
  assert.equal(r.statusCode, 200, r.body);
  const consent = new URL(r.json().url);
  assert.equal(consent.searchParams.get("redirect_uri"), "https://crm.example.test/api/hooks/mailbox/callback");
  const state = consent.searchParams.get("state");

  r = await app.inject({ method: "GET", url: `/hooks/mailbox/callback?code=c1&state=${encodeURIComponent(state)}` });
  assert.equal(r.statusCode, 302, r.body);
  const back = new URL(r.headers.location);
  assert.equal(back.origin + back.pathname, "https://crm.example.test/settings");
  assert.equal(back.searchParams.get("mailbox_connected"), "google");
  assert.equal(back.searchParams.get("mailbox_email"), "me@gmail.test");
  r = await app.inject({ method: "GET", url: `/hooks/mailbox/callback?code=c1&state=${encodeURIComponent(state)}` });
  assert.equal(r.statusCode, 400, "a state is used once");

  r = await call("listMailboxConnections", "staff");
  const [conn] = r.json().connections;
  assert.equal(conn.provider, "google");
  assert.equal(conn.email, "me@gmail.test");
  assert.equal(conn.is_default, true);
  assert.equal(JSON.stringify(r.json()).includes("rt-1"), false, "no tokens leave the server");
  const { rows } = await db.pool.query("SELECT token_enc FROM email_mailboxes WHERE user_id = 'staff'");
  assert.equal(JSON.parse(createSecretBox(KEY).open(rows[0].token_enc)).refresh_token, "rt-1", "sealed");

  assert.equal((await call("setDefaultMailbox", "staff", { provider: "microsoft" })).statusCode, 412);
  assert.equal((await call("setDefaultMailbox", "staff", { provider: "google" })).json().success, true);
  assert.equal((await call("listMailboxConnections", "agencyOwner")).json().connections.length, 0, "only one's own");

  r = await call("disconnectMailbox", "staff", { provider: "google" });
  assert.deepEqual(r.json(), { success: true, provider: "google", revoked: true });
  assert.ok(oauthCalls.some((c) => c.url.includes("/revoke")));
  assert.equal((await call("listMailboxConnections", "staff")).json().connections.length, 0);
  assert.equal((await call("disconnectMailbox", "staff", { provider: "google" })).json().alreadyDisconnected, true);
  assert.equal((await call("listMailboxConnections", "pending")).statusCode, 403, "approved people only");
});

test("mailbox callback errors go back to the app with mailbox_error", async () => {
  const r0 = await call("startMailboxOAuth", "subAdmin", { provider: "google", returnUrl: "https://crm.example.test/p" });
  const state = new URL(r0.json().url).searchParams.get("state");
  const r = await app.inject({ method: "GET", url: `/hooks/mailbox/callback?error=access_denied&state=${encodeURIComponent(state)}` });
  assert.equal(r.statusCode, 302);
  const back = new URL(r.headers.location);
  assert.equal(back.searchParams.get("mailbox_error"), "Permission was not granted.");
  assert.equal(back.searchParams.get("mailbox_provider"), "google");
  const bad = await app.inject({ method: "GET", url: "/hooks/mailbox/callback?code=x&state=nope" });
  assert.equal(bad.statusCode, 400);
});

/* ---- agency Twilio ------------------------------------------------------------------------------------------------ */

test("agency default Twilio: save, status, statuses list, default number, delete; agency owners only", async () => {
  assert.equal((await call("saveTwilioCredentials", "staff", { accountId: "agency_default", account_sid: AC, auth_token: "t" })).statusCode, 403);
  assert.equal((await call("getTwilioStatus", "agencyOwner", { accountId: "S1" })).statusCode, 404, "sub-accounts use /v1/accounts/:a/phone");
  assert.equal((await call("getTwilioStatus", "agencyOwner", { accountId: "agency_default:A2" })).statusCode, 403, "not another agency");

  let r = await call("validateTwilioCredentials", "agencyOwner", { accountId: "validate", account_sid: AC, auth_token: "t" });
  assert.equal(r.statusCode, 200, r.body);
  assert.equal(r.json().numbers[0].phone_number, "+15550001234");

  r = await call("saveTwilioCredentials", "agencyOwner", { accountId: "agency_default", account_sid: AC, auth_token: "secret-token", default_number: "+15550001234", api_key_sid: `SK${hex(3)}`, api_secret: "s", twiml_app_sid: `AP${hex(4)}` });
  assert.equal(r.statusCode, 200, r.body);
  assert.equal(r.json().connected, true);
  assert.equal(r.json().voice_configured, true);
  assert.equal(JSON.stringify(r.json()).includes("secret-token"), false);
  const { rows } = await db.pool.query("SELECT cred_key, agency_id FROM twilio_credentials WHERE cred_key LIKE 'agency_default%'");
  assert.deepEqual(rows, [{ cred_key: "agency_default:A1", agency_id: "A1" }]);

  r = await call("listTwilioStatuses", "agencyOwner", { agencyId: "A2" });
  assert.equal(r.statusCode, 200);
  assert.deepEqual(Object.keys(r.json().bySubAccount).sort(), ["agency_default", "agency_default:A1"], "own agency only");
  assert.equal((await call("listTwilioStatuses", "otherOwner")).json().bySubAccount.agency_default, undefined);
  assert.equal((await call("listTwilioStatuses", "staff")).statusCode, 403);
  r = await call("listTwilioStatuses", "platform", { agencyId: "A1" });
  assert.equal(r.json().bySubAccount.agency_default.default_number, "+15550001234");

  assert.equal((await call("setDefaultCountryCode", "agencyOwner", { accountId: "agency_default", countryCode: "+1" })).json().default_country_code, "1");
  assert.equal((await call("getTwilioStatus", "agencyOwner", { accountId: "A1" })).json().default_country_code, "1");
  assert.equal((await call("deleteTwilioCredentials", "agencyOwner", { accountId: "agency_default" })).json().success, true);
  assert.equal((await call("getTwilioStatus", "agencyOwner", { accountId: "agency_default" })).json().connected, false);
});

/* ---- platformEmail ------------------------------------------------------------------------------------------------ */

test("platformEmail: platform admins only; get / check / send_test; changes are server settings", async () => {
  assert.equal((await call("platformEmail", "agencyOwner", { action: "get" })).statusCode, 403);
  let r = await call("platformEmail", "platform", { action: "get" });
  assert.equal(r.statusCode, 200, r.body);
  assert.equal(r.json().provider, "ses");
  assert.equal(r.json().managed_by, "server");
  r = await call("platformEmail", "platform", { action: "send_test", to: "admin@example.test" });
  assert.equal(r.statusCode, 200, r.body);
  assert.equal(r.json().sent, true);
  assert.equal(transport.sent.at(-1).to, "admin@example.test");
  assert.equal((await call("platformEmail", "platform", { action: "save", from_email: "x@y.z" })).statusCode, 412);
  assert.equal((await call("platformEmail", "platform", { action: "nope" })).statusCode, 400);
});

/* ---- profile photos, status, error reports ---------------------------------------------------------------------------- */

test("profile photo upload goes to users/<uid>/ with a public link", async () => {
  const png = Buffer.from("89504e470d0a1a0a0000000d49484452000000010000000108060000001f15c4890000000d4944415478da6300010000050001", "hex");
  const r = await app.inject({ method: "POST", url: "/v1/me/uploads?name=me.png", headers: { ...auth("staff"), "content-type": "image/png" }, payload: png });
  assert.equal(r.statusCode, 201, r.body);
  assert.match(r.json().path, /^users\/staff\/\d+_[0-9a-f]+_me\.png$/);
  assert.match(r.json().url, /^https:\/\/crm\.example\.test\/api\/v1\/files\/users\/staff\//);
  const pub = await app.inject({ method: "GET", url: `/v1/files/${r.json().path}` });
  assert.equal(pub.statusCode, 200, "avatars are public links");
  const txt = await app.inject({ method: "POST", url: "/v1/me/uploads?name=a.txt", headers: { ...auth("staff"), "content-type": "text/plain" }, payload: "hi" });
  assert.equal(txt.statusCode, 400);
  assert.equal((await app.inject({ method: "POST", url: "/v1/me/uploads?name=me.png", headers: { "content-type": "image/png" }, payload: png })).statusCode, 401);
});

test("status page check and browser error reports", async () => {
  const h = await app.inject({ method: "GET", url: "/v1/public/system-health" });
  assert.equal(h.statusCode, 200);
  assert.equal(h.json().ok, true);
  assert.equal(h.json().checks.firestore.ok, true);
  const e = await app.inject({ method: "POST", url: "/v1/public/client-errors", headers: { "content-type": "text/plain;charset=UTF-8" }, payload: JSON.stringify({ message: "boom", name: "Error" }) });
  assert.equal(e.statusCode, 204);
  const bad = await app.inject({ method: "POST", url: "/v1/public/client-errors", headers: { "content-type": "text/plain" }, payload: "not json" });
  assert.equal(bad.statusCode, 400);
});

test("Quick Notes: the caller's own notes only", async () => {
  const req = (method, url, uid, body) => app.inject({ method, url, headers: { ...auth(uid), ...(body ? { "content-type": "application/json" } : {}) }, ...(body ? { payload: JSON.stringify(body) } : {}) });
  assert.equal((await req("POST", "/v1/me/quick-notes", "staff", { text: "  " })).statusCode, 400);
  const n = await req("POST", "/v1/me/quick-notes", "staff", { text: "Call Ravi back", owner_email: "staff@example.test" });
  assert.equal(n.statusCode, 201, n.body);
  assert.equal(n.json().text, "Call Ravi back");
  assert.equal(n.json().owner_email, "staff@example.test");
  const id = n.json().id;
  assert.equal((await req("GET", "/v1/me/quick-notes", "staff")).json().notes.length, 1);
  assert.equal((await req("GET", "/v1/me/quick-notes", "subAdmin")).json().notes.length, 0, "only one's own");
  assert.equal((await req("PATCH", `/v1/me/quick-notes/${id}`, "subAdmin", { text: "x" })).statusCode, 404);
  assert.equal((await req("PATCH", `/v1/me/quick-notes/${id}`, "staff", { text: "Called" })).json().text, "Called");
  assert.equal((await req("DELETE", `/v1/me/quick-notes/${id}`, "staff")).json().ok, true);
  assert.equal((await req("GET", "/v1/me/quick-notes", "pending")).statusCode, 403);
});

test("contact neighbours: newest first, ties by id, nothing skipped", async () => {
  const ids = [];
  for (const n of ["Ann", "Bea", "Cy"]) {
    const r = await app.inject({ method: "POST", url: "/v1/accounts/S1/contacts", headers: { ...auth("subAdmin"), "content-type": "application/json" }, payload: JSON.stringify({ first_name: n }) });
    assert.equal(r.statusCode, 201, r.body);
    ids.push(r.json().contact.id);
  }
  await db.pool.query("UPDATE contacts SET created_at = '2026-11-01T00:00:00Z' WHERE id = ANY($1)", [ids]); // the same instant
  const nb = async (id) => (await app.inject({ method: "GET", url: `/v1/accounts/S1/contacts/${id}/neighbours`, headers: auth("subAdmin") })).json();
  const order = [...ids].sort().reverse(); // newest first = id descending within the same instant
  assert.deepEqual(await nb(order[0]), { prevId: null, nextId: order[1] });
  assert.deepEqual(await nb(order[1]), { prevId: order[0], nextId: order[2] });
  assert.deepEqual(await nb(order[2]), { prevId: order[1], nextId: null });
  assert.equal((await app.inject({ method: "GET", url: `/v1/accounts/S1/contacts/${ids[0]}/neighbours`, headers: auth("outsider") })).statusCode, 403);
});
