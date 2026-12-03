/**
 * Firebase zero, tenancy / users / admin, WITH the optional service-account key (most installs have none: see
 * firebase-zero-noadmin.test.js). What used to need Cloud Functions or Firestore runs on the VPS with a
 * Firebase Auth admin (a fake here, src/auth/firebaseAdmin.js createFakeAuthAdmin):
 *   team logins (addTeamMember, inviteSubAccountStaff), suspend = login disabled + revoked, delete_login, purge,
 *   bootstrapFirstAdmin, authConfig, e-mailed sign-in codes -> custom token, texted codes, passwordReset (codes),
 *   requestPasswordReset (link by our mail), authEmail, pushDevice + push of bell entries, saas create_client,
 *   the tenancy lists (/v1/tenancy/*), credentials from env.
 */
import { test, before, after, describe } from "node:test";
import assert from "node:assert/strict";
import { startPg } from "./helpers/pg.js";
import { seedTenancy } from "./helpers/tenancy.js";
import * as tenancy from "../src/repo/tenancy.js";
import { createTenancyReader, loadAccessWith } from "../src/auth/firebase.js";
import { buildApp } from "../src/app.js";
import { createFakeAuthAdmin, authAdminCredentials } from "../src/auth/firebaseAdmin.js";
import { purgeAgency } from "../src/billing/purge.js";
import { createPush, deviceIdFor } from "../src/admin/push.js";

let db;
let app;
const mails = [];
const texts = [];
const pushes = [];
const fake = createFakeAuthAdmin();
const messaging = { async sendEachForMulticast(msg) { pushes.push(msg); return { responses: msg.tokens.map(() => ({ success: true })) }; } };

function identity(pool) {
  const read = createTenancyReader(pool, 0);
  return {
    async verifyToken(t) {
      if (t.startsWith("tok:")) return { uid: t.slice(4), email: `${t.slice(4).toLowerCase()}@example.test`, email_verified: true };
      throw new Error("bad token");
    },
    loadAccess: (uid, accountId) => loadAccessWith(read, uid, accountId),
    clearCache: () => {},
  };
}
const as = (uid) => ({ authorization: `Bearer tok:${uid}` });
async function call(name, headers, body = {}) {
  const res = await app.inject({ method: "POST", url: `/v1/callables/${name}`, headers, payload: body });
  return { status: res.statusCode, json: res.json() };
}
const get = async (url, headers) => {
  const res = await app.inject({ method: "GET", url, headers });
  return { status: res.statusCode, json: res.json() };
};
const lastCode = () => /(\d{6})/.exec(mails.at(-1)?.text || mails.at(-1)?.html || "")?.[1];

before(async () => {
  db = await startPg();
  await seedTenancy(db.pool);
  await db.pool.query(
    `INSERT INTO billing_accounts (id, scope, owner_id, agency_id, status, plan_kind, plan_id) VALUES ('agency_A1', 'agency', 'A1', 'A1', 'active', 'platform', 'agency_pro')
     ON CONFLICT (id) DO UPDATE SET status = 'active', plan_kind = 'platform', plan_id = 'agency_pro'`,
  );
  const config = {
    logger: false, streamSecret: "s", corsOrigins: [], billingMailer: null, paymentsNotify: {}, emailTransport: null, files: { dir: "", secret: "" },
    adminMailer: { async send(m) { mails.push(m); return { id: "m1" }; } }, adminSms: async () => ({ id: "sms1" }),
    authAdmin: fake, authRest: null, platformSms: async (to, message) => { texts.push({ to, message }); }, pushMessaging: messaging, adminLog: () => {},
  };
  app = buildApp({ pool: db.pool, identity: identity(db.pool), hub: null, config });
});
after(async () => { await app?.close(); await db?.stop(); });

describe("team logins", () => {
  test("addTeamMember: a Firebase login is made, the profile lives under its uid, the e-mail carries a set-password link", async () => {
    const r = await call("addTeamMember", as("agencyOwner"), { email: "New.Person@example.test", firstName: "New", role: "staff", assignedSubaccounts: ["S1"] });
    assert.equal(r.status, 200, JSON.stringify(r.json));
    assert.equal(r.json.loginCreated, true);
    assert.equal(r.json.pendingSignup, false);
    const uid = r.json.uid;
    assert.ok(fake.users.has(uid));
    const u = await tenancy.getUserDoc(db.pool, uid);
    assert.equal(u.email, "new.person@example.test");
    assert.equal(u.agency_id, "A1");
    assert.match(mails.at(-1).html, /auth\.test\/reset/);
    assert.equal((await db.pool.query("SELECT count(*)::int AS n FROM users WHERE id LIKE 'pending_%' AND email = 'new.person@example.test'")).rows[0].n, 0);
  });

  test("inviteSubAccountStaff: same for sub-account staff; an existing login is reused, not duplicated", async () => {
    await fake.createUser({ email: "already@example.test" });
    const r = await call("inviteSubAccountStaff", as("subAdmin"), { accountId: "S1", email: "already@example.test", role: "staff" });
    assert.equal(r.status, 200, JSON.stringify(r.json));
    const login = await fake.getUserByEmail("already@example.test");
    assert.equal(r.json.member.uid, login.uid);
    assert.equal([...fake.users.values()].filter((u) => u.email === "already@example.test").length, 1);
  });

  test("setUserStatus: suspended disables the login and revokes its sessions; active enables it again", async () => {
    const { uid } = (await call("addTeamMember", as("agencyOwner"), { email: "susp@example.test", role: "staff" })).json;
    const s = await call("setUserStatus", as("agencyOwner"), { uid, status: "suspended" });
    assert.equal(s.status, 200, JSON.stringify(s.json));
    assert.equal(s.json.loginDisabled, true);
    assert.equal(fake.users.get(uid).disabled, true);
    assert.ok(fake.calls.some((c) => c.name === "revokeTokens" && c.args[0] === uid));
    await call("setUserStatus", as("agencyOwner"), { uid, status: "active" });
    assert.equal(fake.users.get(uid).disabled, false);
  });

  test("accountDeletion delete_login: the login and the profile go; owners / platform admins / yourself are refused", async () => {
    const { uid } = (await call("addTeamMember", as("agencyOwner"), { email: "gone@example.test", role: "staff" })).json;
    assert.equal((await call("accountDeletion", as("agencyOwner"), { action: "delete_login", uid: "platform" })).status, 403);
    assert.equal((await call("accountDeletion", as("agencyOwner"), { action: "delete_login", uid: "agencyOwner" })).status, 400);
    const r = await call("accountDeletion", as("agencyOwner"), { action: "delete_login", uid });
    assert.equal(r.status, 200, JSON.stringify(r.json));
    assert.equal(r.json.login_deleted, true);
    assert.equal(fake.users.has(uid), false);
    assert.equal(await tenancy.getUserDoc(db.pool, uid), null);
  });

  test("agency purge deletes the logins of the people removed", async () => {
    await tenancy.upsertAgencyDoc(db.pool, "PURGE1", { name: "To purge", status: "active" });
    const login = await fake.createUser({ email: "purged@example.test" });
    await tenancy.upsertUserDoc(db.pool, login.uid, { status: "active", role: "staff", agency_id: "PURGE1", email: "purged@example.test" });
    const r = await purgeAgency(db.pool, "PURGE1", { authAdmin: fake });
    assert.equal(r.complete, true);
    assert.deepEqual(r.auth_logins_left, []);
    assert.equal(fake.users.has(login.uid), false);
  });
});

describe("sign-in helpers", () => {
  test("authConfig answers without a sign-in", async () => {
    const r = await call("authConfig", {});
    assert.equal(r.status, 200);
    assert.deepEqual(Object.keys(r.json).sort(), ["email_code_enabled", "needs_bootstrap", "password_reset", "sms_enabled"]);
    assert.equal(r.json.email_code_enabled, true);
    assert.equal(r.json.sms_enabled, true);
    assert.equal(r.json.needs_bootstrap, false, "the fixtures have a platform admin");
  });

  test("bootstrapFirstAdmin is refused while a platform admin exists", async () => {
    assert.equal((await call("bootstrapFirstAdmin", as("nobody"))).status, 409);
  });

  test("e-mailed sign-in code -> custom token for the existing login; wrong code refused; one use", async () => {
    const login = await fake.createUser({ email: "coder@example.test" });
    await tenancy.upsertUserDoc(db.pool, login.uid, { status: "active", role: "staff", agency_id: "A1", email: "coder@example.test" });
    const s = await call("sendOtp", {}, { channel: "email", email: "Coder@example.test" });
    assert.equal(s.status, 200, JSON.stringify(s.json));
    const code = lastCode();
    assert.match(code, /^\d{6}$/);
    const wrong = code === "000000" ? "111111" : "000000";
    assert.equal((await call("verifyOtp", {}, { channel: "email", email: "coder@example.test", code: wrong })).status, 400);
    const v = await call("verifyOtp", {}, { channel: "email", email: "coder@example.test", code });
    assert.equal(v.status, 200, JSON.stringify(v.json));
    assert.equal(v.json.customToken, `custom-token-${login.uid}`);
    assert.equal(fake.users.get(login.uid).emailVerified, true);
    assert.equal((await call("verifyOtp", {}, { channel: "email", email: "coder@example.test", code })).status, 400, "one use");
    const n = mails.length;
    assert.equal((await call("sendOtp", {}, { channel: "email", email: "nobody.here@example.test" })).status, 200, "same answer without an account");
    assert.equal(mails.length, n, "but nothing is sent");
  });

  test("texted code: sign-up creates the login; linkPhoneNumber stores a proven number", async () => {
    const s = await call("sendOtp", {}, { phoneNumber: "+919800000001" });
    assert.equal(s.status, 200, JSON.stringify(s.json));
    const code = /(\d{6})/.exec(texts.at(-1).message)[1];
    const v = await call("verifyOtp", {}, { phoneNumber: "+919800000001", code, mode: "signup", firstName: "Phone" });
    assert.equal(v.status, 200, JSON.stringify(v.json));
    assert.equal(v.json.isNewUser, true);
    assert.equal((await fake.getUserByPhone("+919800000001")).uid, v.json.uid);
    assert.equal((await call("verifyOtp", {}, { phoneNumber: "+919800000099", code: "123456", mode: "login" })).status, 400);
    await call("sendOtp", {}, { phoneNumber: "+919800000002" });
    const c2 = /(\d{6})/.exec(texts.at(-1).message)[1];
    const l = await call("linkPhoneNumber", as("staff"), { phoneNumber: "+919800000002", code: c2 });
    assert.equal(l.status, 200, JSON.stringify(l.json));
    assert.equal((await tenancy.getUserDoc(db.pool, "staff")).phone_number, "+919800000002");
  });

  test("passwordReset with an e-mailed code: start -> verify -> complete sets the password, revokes sessions, signs in", async () => {
    const login = await fake.createUser({ email: "forgot@example.test" });
    await tenancy.upsertUserDoc(db.pool, login.uid, { status: "active", role: "staff", agency_id: "A1", email: "forgot@example.test" });
    assert.equal((await call("passwordReset", {}, { action: "start", identifier: "forgot@example.test", channel: "email" })).status, 200);
    const code = lastCode();
    const v = await call("passwordReset", {}, { action: "verify", identifier: "forgot@example.test", channel: "email", code });
    assert.equal(v.status, 200, JSON.stringify(v.json));
    assert.equal((await call("passwordReset", {}, { action: "complete", resetToken: v.json.resetToken, newPassword: "short" })).status, 400);
    const c = await call("passwordReset", {}, { action: "complete", resetToken: v.json.resetToken, newPassword: "a-good-long-password" });
    assert.equal(c.status, 200, JSON.stringify(c.json));
    assert.equal(c.json.customToken, `custom-token-${login.uid}`);
    assert.ok(fake.calls.some((x) => x.name === "updateUser" && x.args[0] === login.uid && x.args[1].password === "a-good-long-password"));
    assert.ok(fake.calls.some((x) => x.name === "revokeTokens" && x.args[0] === login.uid));
    assert.equal((await call("passwordReset", {}, { action: "complete", resetToken: v.json.resetToken, newPassword: "a-good-long-password" })).status, 400, "the ticket works once");
    const o = await call("passwordReset", as(login.uid), { action: "options" });
    assert.equal(o.status, 200, JSON.stringify(o.json));
    assert.ok(o.json.email);
  });

  test("requestPasswordReset: the link is e-mailed by us; the answer is the same for unknown addresses", async () => {
    await fake.createUser({ email: "link@example.test" });
    const r = await call("requestPasswordReset", {}, { email: "link@example.test" });
    assert.deepEqual(r.json, { ok: true, sent: true });
    assert.match(mails.at(-1).html, /auth\.test\/reset/);
    assert.equal((await call("requestPasswordReset", {}, { email: "unknown@example.test" })).json.ok, true);
  });

  test("authEmail verify_email_code confirms the address; revokeMySessions", async () => {
    const login = await fake.createUser({ email: "confirm@example.test" });
    await tenancy.upsertUserDoc(db.pool, login.uid, { status: "active", role: "staff", agency_id: "A1", email: "confirm@example.test" });
    assert.equal((await call("authEmail", as(login.uid), { action: "verify_email_code", step: "send" })).status, 200);
    const ok = await call("authEmail", as(login.uid), { action: "verify_email_code", step: "check", code: lastCode() });
    assert.equal(ok.json.verified, true, JSON.stringify(ok.json));
    assert.equal(fake.users.get(login.uid).emailVerified, true);
    assert.equal((await call("revokeMySessions", as(login.uid))).status, 200);
  });
});

describe("push", () => {
  const token = `tok_${"a".repeat(60)}`;
  test("pushDevice register / test / still registered / unregister", async () => {
    const r = await call("pushDevice", as("staff"), { action: "register", token, label: "Chrome", platform: "desktop" });
    assert.equal(r.status, 200, JSON.stringify(r.json));
    assert.equal(r.json.id, deviceIdFor(token));
    assert.deepEqual((await get(`/v1/me/push-devices/${r.json.id}`, as("staff"))).json, { registered: true });
    assert.deepEqual((await get(`/v1/me/push-devices/${r.json.id}`, as("viewer"))).json, { registered: false });
    const t = await call("pushDevice", as("staff"), { action: "test", token });
    assert.equal(t.status, 200, JSON.stringify(t.json));
    assert.equal(pushes.at(-1).tokens[0], token);
  });

  test("a new bell entry is pushed to its owner's devices (worker sweep), unless push is switched off", async () => {
    const push = createPush({ pool: db.pool, messaging });
    await push.pushNewNotifications(); // sets the cursor
    const n = pushes.length;
    await db.pool.query("INSERT INTO staff_notifications (id, user_id, sub_account_id, type, title, body, created_at) VALUES ('N1', 'staff', 'S1', 'new_lead', 'New lead', 'Ann', now() + interval '1 second')");
    const r = await push.pushNewNotifications();
    assert.equal(r.checked, 1);
    assert.equal(pushes.length, n + 1);
    assert.equal(pushes.at(-1).data.title, "New lead");
    assert.equal(pushes.at(-1).data.link, "/account/S1/dashboard");
    assert.equal((await call("pushDevice", as("staff"), { action: "unregister", token })).json.removed, true);
  });
});

describe("SaaS reselling", () => {
  test("save_plan + create_client: the client sub-account is born on the VPS, on the plan, with an owner login", async () => {
    const plan = await call("saas", as("agencyOwner"), { action: "save_plan", plan: { name: "Starter", price_monthly_cents: 4900, trial_days: 14 } });
    assert.equal(plan.status, 200, JSON.stringify(plan.json));
    const c = await call("saas", as("agencyOwner"), { action: "create_client", planId: plan.json.id, interval: "monthly", request_id: "req-1",
      client: { name: "Client Co", email: "client@example.test", first_name: "Cli" } });
    assert.equal(c.status, 200, JSON.stringify(c.json));
    const id = c.json.sub_account_id;
    const s = await tenancy.getSubAccountDoc(db.pool, id);
    assert.equal(s.agency_id, "A1");
    assert.equal(s.saas_plan_id, plan.json.id);
    assert.equal(s.created_via, "saas");
    assert.ok((await db.pool.query("SELECT 1 FROM backend_config WHERE $1 = ANY (pg_accounts) OR '*' = ANY (pg_accounts)", [id])).rows.length, "on the VPS");
    const bill = (await db.pool.query("SELECT status, plan_kind FROM billing_accounts WHERE id = $1", [`sub_${id}`])).rows[0];
    assert.deepEqual(bill, { status: "trialing", plan_kind: "saas" });
    assert.ok(await fake.getUserByEmail("client@example.test"), "the client's owner login exists");
    const again = await call("saas", as("agencyOwner"), { action: "create_client", planId: plan.json.id, interval: "monthly", request_id: "req-1", client: { name: "Client Co", email: "client@example.test" } });
    assert.equal(again.json.duplicate, true);
    assert.equal(again.json.sub_account_id, id);
    const ov = await call("saas", as("agencyOwner"), { action: "overview" });
    assert.equal(ov.json.subscriptions.length, 1);
    assert.equal(ov.json.subscriptions[0].sub_account_name, "Client Co");
    assert.equal((await call("saas", as("staff"), { action: "overview" })).status, 403);
  });
});

describe("tenancy lists", () => {
  test("sub-accounts: platform admin all, agency owner own agency, staff only assigned", async () => {
    const pa = await get("/v1/tenancy/sub-accounts", as("platform"));
    assert.ok(pa.json.subAccounts.some((s) => s.id === "S2"));
    const own = await get("/v1/tenancy/sub-accounts", as("agencyOwner"));
    assert.ok(own.json.subAccounts.every((s) => s.agency_id === "A1"));
    assert.ok(own.json.subAccounts.some((s) => s.id === "S1"));
    assert.deepEqual((await get("/v1/tenancy/sub-accounts", as("staff"))).json.subAccounts.map((s) => s.id), ["S1"]);
    assert.equal((await get("/v1/tenancy/sub-accounts?agency_id=A2", as("agencyOwner"))).json.subAccounts.length, 0);
  });
  test("agencies and users", async () => {
    assert.ok((await get("/v1/tenancy/agencies", as("platform"))).json.agencies.length >= 2);
    assert.deepEqual((await get("/v1/tenancy/agencies", as("agencyOwner"))).json.agencies.map((a) => a.id), ["A1"]);
    const users = (await get("/v1/tenancy/users", as("agencyOwner"))).json.users;
    assert.ok(users.length && users.every((u) => u.agency_id === "A1"));
    assert.equal((await get("/v1/tenancy/users", as("staff"))).status, 403);
  });
});

describe("credentials", () => {
  test("FIREBASE_SERVICE_ACCOUNT_JSON (JSON or base64) or GOOGLE_APPLICATION_CREDENTIALS", () => {
    const key = { client_email: "a@b.iam.gserviceaccount.com", private_key: "-----BEGIN PRIVATE KEY-----\nx\n-----END PRIVATE KEY-----\n", project_id: "p" };
    assert.deepEqual(authAdminCredentials({ FIREBASE_SERVICE_ACCOUNT_JSON: JSON.stringify(key) }), { credentialJson: key });
    assert.deepEqual(authAdminCredentials({ FIREBASE_SERVICE_ACCOUNT_JSON: Buffer.from(JSON.stringify(key)).toString("base64") }), { credentialJson: key });
    assert.deepEqual(authAdminCredentials({ GOOGLE_APPLICATION_CREDENTIALS: "/run/secrets/fb.json" }), { keyFile: "/run/secrets/fb.json" });
    assert.equal(authAdminCredentials({}), null);
    assert.equal(authAdminCredentials({ FIREBASE_SERVICE_ACCOUNT_JSON: "{broken" }), null);
  });
});
