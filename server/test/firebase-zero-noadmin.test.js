/**
 * Firebase zero WITHOUT any Firebase admin credential (the production set-up): only the public Auth REST API with the
 * web API key (a fake here: src/auth/firebaseAuthRest.js createFakeAuthRestFetch) and the VPS's own state.
 *   invite-first (placeholder + sign-up link, linked by verified e-mail on the first token, or by the link in the
 *   invitation e-mail), suspension = 403 on every
 *   call + sessions revoked, sign out everywhere (auth_sessions vs the token's auth_time), password reset / verify /
 *   change e-mail through accounts:sendOobCode, delete_login and purge without touching Firebase, authConfig.
 */
import { test, before, after, describe } from "node:test";
import assert from "node:assert/strict";
import { startPg } from "./helpers/pg.js";
import { seedTenancy } from "./helpers/tenancy.js";
import * as tenancy from "../src/repo/tenancy.js";
import { createTenancyReader, loadAccessWith } from "../src/auth/firebase.js";
import { buildApp } from "../src/app.js";
import { createAuthRest, createFakeAuthRestFetch } from "../src/auth/firebaseAuthRest.js";
import { createSessionGuard, revokeSessions } from "../src/auth/sessions.js";
import { purgeAgency } from "../src/billing/purge.js";

let db;
let app;
const mails = [];
const NOW_S = Math.floor(Date.now() / 1000);
// tokens: "tok:<uid>[@<auth_time seconds>]"; the e-mail is <uid>@example.test (verified)
const users = { "idtok-ver": { uid: "staff", email: "staff@example.test", emailVerified: false } };
const rest = createFakeAuthRestFetch({ users: { ...users, x: { uid: "known", email: "known@example.test" } } });

function identity(pool) {
  const read = createTenancyReader(pool, 0);
  return {
    async verifyToken(t) {
      const un = /^unver:([^@]+)$/.exec(t); // a password sign-up that has not confirmed its e-mail yet
      if (un) return { uid: un[1], email: `${un[1].split("+")[0]}@example.test`, email_verified: false, name: "New Person", auth_time: NOW_S };
      if (t === "idtok-ver") return { uid: "staff", email: "staff@example.test", email_verified: false, auth_time: NOW_S + 5 };
      const m = /^tok:([^@]+)(?:@(\d+))?$/.exec(t);
      if (m) return { uid: m[1], email: `${m[1].toLowerCase()}@example.test`, email_verified: true, auth_time: m[2] ? Number(m[2]) : NOW_S };
      throw new Error("bad token");
    },
    loadAccess: (uid, accountId) => loadAccessWith(read, uid, accountId),
    clearCache: () => {},
  };
}
const as = (uid, at = null) => ({ authorization: `Bearer tok:${uid}${at ? `@${at}` : ""}` });
async function call(name, headers, body = {}) {
  const res = await app.inject({ method: "POST", url: `/v1/callables/${name}`, headers, payload: body });
  return { status: res.statusCode, json: res.json() };
}
const me = async (headers) => (await app.inject({ method: "GET", url: "/v1/me", headers })).statusCode;

before(async () => {
  db = await startPg();
  await seedTenancy(db.pool);
  app = buildApp({ pool: db.pool, identity: identity(db.pool), hub: null, config: {
    logger: false, streamSecret: "s", corsOrigins: [], billingMailer: null, paymentsNotify: {}, emailTransport: null, files: { dir: "", secret: "" },
    adminMailer: { async send(m) { mails.push(m); return { id: "m1" }; } }, adminSms: async () => ({ id: "s1" }),
    authAdmin: null, authRest: createAuthRest({ apiKey: "web-key", fetch: rest.fetch }), sessionGuardTtlMs: 0, adminLog: () => {},
  } });
});
after(async () => { await app?.close(); await db?.stop(); });

describe("invite-first (no admin credential)", () => {
  test("a new team member is invited; they sign up themselves and are linked by their verified e-mail", async () => {
    const r = await call("addTeamMember", as("agencyOwner"), { email: "Fresh.One@example.test", role: "staff", assignedSubaccounts: ["S1"] });
    assert.equal(r.status, 200, JSON.stringify(r.json));
    assert.equal(r.json.pendingSignup, true);
    assert.match(r.json.uid, /^pending_/);
    assert.match(mails.at(-1).html, /\/join\/join_/, "the e-mail links to the page that takes their place");
    assert.equal(rest.calls.filter((c) => c.method === "accounts:signUp").length, 0, "no login is created for them");
    // their first verified token: GET /v1/me links the invitation to their own uid
    assert.equal(await me(as("fresh.one")), 200);
    const u = await tenancy.getUserDoc(db.pool, "fresh.one");
    assert.equal(u.agency_id, "A1");
    assert.deepEqual(u.assigned_subaccounts, ["S1"]);
  });

  const joinToken = () => /\/join\/(join_[\w-]+)/.exec(mails.at(-1).html)[1];
  const unver = (uid) => ({ authorization: `Bearer unver:${uid}` });

  test("the link in the invitation e-mail is enough: a password sign-up joins the team, with no agency of its own", async () => {
    const r = await call("inviteSubAccountStaff", as("agencyOwner"), { accountId: "S1", email: "nora@example.test", firstName: "Nora", lastName: "Day", role: "staff" });
    assert.equal(r.status, 200, JSON.stringify(r.json));
    const token = joinToken();
    const { rows } = await db.pool.query("SELECT data->>'invite_links' AS l FROM users WHERE email = 'nora@example.test'");
    assert.doesNotMatch(rows[0].l, new RegExp(token), "only a hash of the link is stored");
    const look = await call("getSubAccountInvite", {}, { token });
    assert.deepEqual([look.json.valid, look.json.email, look.json.name, look.json.sub_account_id, look.json.role], [true, "nora@example.test", "Nora Day", "S1", "staff"]);

    const other = await call("ensureUserProfile", unver("mallory"), { inviteToken: token });
    assert.equal(other.status, 403, "someone with another address cannot use it");
    assert.equal(await tenancy.getUserDoc(db.pool, "mallory"), null, "and gets no agency by mistake");

    const agencies = async () => (await db.pool.query("SELECT count(*)::int AS n FROM agencies")).rows[0].n;
    const before = await agencies();
    assert.equal((await call("ensureUserProfile", unver("nora"), { inviteToken: token })).status, 200);
    const u = await tenancy.getUserDoc(db.pool, "nora");
    assert.deepEqual([u.agency_id, u.role, u.assigned_subaccounts], ["A1", "staff", ["S1"]]);
    assert.equal(await agencies(), before);
    const ok = await call("acceptSubAccountInvite", unver("nora"), { token });
    assert.deepEqual([ok.status, ok.json.subAccountId], [200, "S1"]);
    assert.equal((await call("getSubAccountInvite", {}, { token })).json.reason, "exhausted", "it works once");
    assert.equal((await db.pool.query("SELECT count(*)::int AS n FROM users WHERE email = 'nora@example.test'")).rows[0].n, 1, "the kept place is gone");
  });

  test("someone who signed up on their own first still joins with the link, and their empty agency goes", async () => {
    await call("inviteSubAccountStaff", as("agencyOwner"), { accountId: "S1", email: "omar@example.test", firstName: "Omar", role: "viewer" });
    const token = joinToken();
    await call("ensureUserProfile", unver("omar"), {});
    const own = (await tenancy.getUserDoc(db.pool, "omar")).agency_id;
    assert.notEqual(own, "A1");
    const ok = await call("acceptSubAccountInvite", unver("omar"), { token });
    assert.equal(ok.status, 200, JSON.stringify(ok.json));
    const u = await tenancy.getUserDoc(db.pool, "omar");
    assert.deepEqual([u.agency_id, u.role, u.assigned_subaccounts], ["A1", "viewer", ["S1"]]);
    assert.equal(await tenancy.getAgencyDoc(db.pool, own), null);
  });

  test("a removed or expired invitation stops working, and never makes an agency", async () => {
    await call("addTeamMember", as("agencyOwner"), { email: "pia@example.test", role: "staff", assignedSubaccounts: ["S1"] });
    const token = joinToken();
    const { rows } = await db.pool.query("SELECT id FROM users WHERE email = 'pia@example.test'");
    await db.pool.query(`UPDATE users SET data = jsonb_set(data, '{invite_links,0,at}', '"2020-01-01T00:00:00.000Z"') WHERE id = $1`, [rows[0].id]);
    assert.equal((await call("getSubAccountInvite", {}, { token })).json.reason, "expired");
    assert.equal((await call("ensureUserProfile", unver("pia"), { inviteToken: token })).status, 400);
    await db.pool.query("DELETE FROM users WHERE id = $1", [rows[0].id]);
    assert.equal((await call("getSubAccountInvite", {}, { token })).json.reason, "not-found");
    assert.equal((await call("ensureUserProfile", unver("pia"), { inviteToken: token })).status, 404);
    assert.equal(await tenancy.getUserDoc(db.pool, "pia"), null);
  });
});

describe("disable / sessions on the VPS", () => {
  test("suspended: every call answers 403 'disabled'; earlier sessions are revoked; re-enabled + a new sign-in works", async () => {
    assert.equal(await me(as("unassigned")), 200);
    const s = await call("setUserStatus", as("agencyOwner"), { uid: "unassigned", status: "suspended" });
    assert.equal(s.status, 200, JSON.stringify(s.json));
    assert.equal(s.json.sessionsRevoked, true);
    const old = await call("listSubAccountStaff", as("unassigned", NOW_S - 60), { accountId: "S1" });
    assert.equal(old.status, 401, "a token from before the suspension is refused");
    const fresh = await call("requestAccess", as("unassigned", NOW_S + 60), { accountId: "S1", kind: "module", module: "contacts" });
    assert.equal(fresh.status, 403);
    assert.match(fresh.json.error.message, /disabled/);
    await call("setUserStatus", as("agencyOwner"), { uid: "unassigned", status: "active" });
    assert.equal(await me(as("unassigned", NOW_S + 60)), 200, "after re-enabling, a new sign-in works");
  });

  test("revokeMySessions: tokens signed in before now are refused, newer ones work", async () => {
    assert.equal((await call("revokeMySessions", as("viewer"))).status, 200);
    assert.equal(await me(as("viewer", NOW_S - 120)), 401);
    assert.equal(await me(as("viewer", NOW_S + 120)), 200);
  });

  test("the guard compares whole seconds like firebase-admin and caches per person", async () => {
    await revokeSessions(db.pool, "gX", 1_700_000_000_500);
    const g = createSessionGuard(db.pool, { ttlMs: 60000 }); // loads the table at once (revokeNow drops it in the app)
    assert.ok(await g.check({ uid: "gX", auth_time: 1_699_999_999 }));
    assert.equal(await g.check({ uid: "gX", auth_time: 1_700_000_000 }), null);
    assert.equal(await g.check({ uid: "neverRevoked", auth_time: 1 }), null);
  });
});

describe("links through the Auth REST API", () => {
  test("requestPasswordReset: Firebase sends the link (PASSWORD_RESET with the web key); unknown addresses look the same", async () => {
    const r = await call("requestPasswordReset", {}, { email: "known@example.test" });
    assert.deepEqual(r.json, { ok: true, sent: true });
    const c = rest.calls.at(-1);
    assert.deepEqual([c.method, c.key, c.body.requestType, c.body.email], ["accounts:sendOobCode", "web-key", "PASSWORD_RESET", "known@example.test"]);
    assert.equal((await call("requestPasswordReset", {}, { email: "nobody@example.test" })).json.ok, true);
  });

  test("passwordReset by e-mail sends the same link; codes are refused with reason use_link", async () => {
    const s = await call("passwordReset", {}, { action: "start", identifier: "known@example.test", channel: "email" });
    assert.equal(s.json.link, true, JSON.stringify(s.json));
    const v = await call("passwordReset", {}, { action: "verify", identifier: "known@example.test", channel: "email", code: "123456" });
    assert.equal(v.json.error.details?.reason, "use_link", JSON.stringify(v.json));
    const sms = await call("passwordReset", {}, { action: "start", identifier: "+919800000000", channel: "sms" });
    assert.equal(sms.json.error.details?.reason, "use_link");
  });

  test("authEmail: verify / change e-mail with the person's own ID token; codes say use_link", async () => {
    const h = { authorization: "Bearer idtok-ver" };
    const v = await call("authEmail", h, { action: "verify_email" });
    assert.equal(v.status, 200, JSON.stringify(v.json));
    let c = rest.calls.at(-1);
    assert.deepEqual([c.body.requestType, c.body.idToken], ["VERIFY_EMAIL", "idtok-ver"]);
    assert.equal((await call("authEmail", as("staff"), { action: "verify_email" })).json.already_verified, true, "the token says verified");
    const ch = await call("authEmail", h, { action: "change_email", newEmail: "New@Example.test" });
    assert.equal(ch.status, 200, JSON.stringify(ch.json));
    c = rest.calls.at(-1);
    assert.deepEqual([c.body.requestType, c.body.newEmail], ["VERIFY_AND_CHANGE_EMAIL", "new@example.test"]);
    assert.equal((await call("authEmail", h, { action: "verify_email_code", step: "send" })).json.error.details?.reason, "use_link");
  });

  test("authConfig: no code sign-in without an admin credential; resets by link", async () => {
    const r = await call("authConfig", {});
    assert.equal(r.json.email_code_enabled, false);
    assert.equal(r.json.sms_enabled, false);
    assert.equal(r.json.password_reset, "link");
    assert.equal((await call("verifyOtp", {}, { channel: "email", email: "known@example.test", code: "123456" })).status, 503);
  });
});

describe("delete / purge without Firebase", () => {
  test("delete_login: the profile goes and its sessions end; the Firebase login stays (reported)", async () => {
    await tenancy.upsertUserDoc(db.pool, "leaver", { status: "active", role: "staff", agency_id: "A1", email: "leaver@example.test" });
    const r = await call("accountDeletion", as("agencyOwner"), { action: "delete_login", uid: "leaver" });
    assert.equal(r.status, 200, JSON.stringify(r.json));
    assert.deepEqual([r.json.login_deleted, r.json.profile_deleted], [false, true]);
    assert.equal(await tenancy.getUserDoc(db.pool, "leaver"), null);
    assert.equal(await me(as("leaver", NOW_S - 10)), 401, "earlier sessions are refused");
  });

  test("agency purge: VPS rows go, sessions revoked, logins listed as left", async () => {
    await tenancy.upsertAgencyDoc(db.pool, "PURGEX", { name: "Gone", status: "active" });
    await tenancy.upsertUserDoc(db.pool, "purgedU", { status: "active", role: "staff", agency_id: "PURGEX", email: "p@example.test" });
    const r = await purgeAgency(db.pool, "PURGEX", { authAdmin: null });
    assert.deepEqual(r.auth_logins_left, ["purgedU"]);
    assert.equal(await tenancy.getUserDoc(db.pool, "purgedU"), null);
    assert.equal((await db.pool.query("SELECT 1 FROM auth_sessions WHERE uid = 'purgedU'")).rows.length, 1);
  });
});
