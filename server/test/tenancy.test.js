/**
 * Tenancy in PostgreSQL (migrations/003_tenancy.sql): document round trips, the permission rules on profiles loaded
 * from PostgreSQL (must match the Firestore-shaped fixtures case by case), the 30 s cache, Firebase ID-token checks
 * with public keys only, and the /v1/me, /v1/agencies/:id, /v1/accounts/:id routes.
 */
import { test, before, after, describe } from "node:test";
import assert from "node:assert/strict";
import { generateKeyPairSync, sign } from "node:crypto";
import { startPg } from "./helpers/pg.js";
import { USERS, SUBS, auth } from "./helpers/fixtures.js";
import { seedTenancy, SUB_EXTRAS } from "./helpers/tenancy.js";
import * as tenancy from "../src/repo/tenancy.js";
import { authorize, checkStaffBox, seesOnlyAssigned, isAdminOf } from "../src/auth/permissions.js";
import { createFirebaseIdentity, createTokenVerifier, createTenancyReader, loadAccessWith } from "../src/auth/firebase.js";
import { buildApp } from "../src/app.js";

let db;
before(async () => {
  db = await startPg();
  await seedTenancy(db.pool);
});
after(async () => {
  await db?.stop();
});

describe("documents round-trip through the tenancy tables", () => {
  test("Users: columns + data + subaccount_access map, Firestore timestamp forms, absent fields stay absent", async () => {
    const doc = {
      email: " Mixed@Example.TEST ",
      display_name: "Mixed Case",
      role: "staff",
      status: "active",
      agency_id: "A1",
      assigned_subaccounts: ["S1"],
      permissions: { contacts: { edit_contacts: false }, calendars: { enabled: true } },
      restrict_assigned_data: true,
      created_at: { _seconds: 1788000000, _nanoseconds: 0 },
      updated_at: "2026-11-01T00:00:00Z",
      call_settings: { inbound_number: "+911234" },
      signature: "Regards",
      subaccount_access: {
        S1: { role: "viewer", permissions: { contacts: { view_contacts: true } }, assigned_at: "2026-10-01T00:00:00Z", invited_by: "agencyOwner" },
        S2: { status: "suspended" },
      },
    };
    await tenancy.upsertUserDoc(db.pool, "roundtrip", doc);
    const got = await tenancy.getUserDoc(db.pool, "roundtrip");
    assert.deepEqual(got, {
      id: "roundtrip",
      email: "mixed@example.test",
      display_name: "Mixed Case",
      role: "staff",
      status: "active",
      agency_id: "A1",
      assigned_subaccounts: ["S1"],
      permissions: { contacts: { edit_contacts: false }, calendars: { enabled: true } },
      restrict_assigned_data: true,
      created_at: new Date(1788000000 * 1000).toISOString(),
      updated_at: "2026-11-01T00:00:00.000Z",
      call_settings: { inbound_number: "+911234" },
      signature: "Regards",
      subaccount_access: {
        S1: { role: "viewer", permissions: { contacts: { view_contacts: true } }, assigned_at: "2026-10-01T00:00:00.000Z", invited_by: "agencyOwner" },
        S2: { status: "suspended" },
      },
    });
    const rows = await db.pool.query("SELECT sub_account_id, role, status FROM user_subaccount_access WHERE user_id = 'roundtrip' ORDER BY 1");
    assert.deepEqual(rows.rows, [{ sub_account_id: "S1", role: "viewer", status: null }, { sub_account_id: "S2", role: null, status: "suspended" }]);

    // Re-import replaces the access rows (a removed invitation disappears).
    await tenancy.upsertUserDoc(db.pool, "roundtrip", { ...doc, subaccount_access: { S1: { role: "staff" } } });
    assert.deepEqual((await tenancy.getUserDoc(db.pool, "roundtrip")).subaccount_access, { S1: { role: "staff" } });
    await tenancy.upsertUserDoc(db.pool, "roundtrip", { role: "staff", status: "pending" });
    const bare = await tenancy.getUserDoc(db.pool, "roundtrip");
    assert.deepEqual(bare, { id: "roundtrip", role: "staff", status: "pending", assigned_subaccounts: [] });
    assert.equal(await tenancy.getUserDoc(db.pool, "nobody"), null);
  });

  test("SubAccount: created_date kept, settings / labs as maps, unknown fields in data", async () => {
    const got = await tenancy.getSubAccountDoc(db.pool, "S1");
    assert.deepEqual(got, { ...SUBS.S1, ...SUB_EXTRAS.S1, created_date: "2026-09-03T10:00:00.000Z" });
    const row = (await db.pool.query("SELECT agency_id, owner_uid, plan, data FROM sub_accounts WHERE id = 'S1'")).rows[0];
    assert.deepEqual(row, { agency_id: "A1", owner_uid: "owner1", plan: "pro", data: { tags: ["VIP"] } });
    assert.equal((await tenancy.getSubAccountDoc(db.pool, "ORPHAN")).agency_id, undefined);
  });

  test("Agency, TenantLock, SystemSettings", async () => {
    const a = await tenancy.getAgencyDoc(db.pool, "A1");
    assert.equal(a.owner_email, "owner@example.test");
    assert.deepEqual(a.labs, { agency_quick_notes: true });
    await tenancy.setTenantLock(db.pool, "S2__all", true, "agency");
    assert.deepEqual(await tenancy.getLocks(db.pool, "S2"), { users: false, all: true });
    await tenancy.setTenantLock(db.pool, "S2__all", false);
    assert.deepEqual(await tenancy.getLocks(db.pool, "S2"), { users: false, all: false });
    assert.equal((await tenancy.getPlatformSetting(db.pool, "platform_config")).maintenanceMode, false);
  });
});

describe("permission rules on profiles loaded from PostgreSQL", () => {
  const read = () => createTenancyReader(db.pool, 0); // no cache: every case reads the database
  const fixtureCtx = (uid, accountId, extra = {}) => ({ uid, token: { uid }, profile: USERS[uid] || null, accountId, subAccount: SUBS[accountId] || null, locks: {}, maintenance: false, ...extra });
  const pgCtx = async (r, uid, accountId) => ({ uid, token: { uid }, accountId, ...(await loadAccessWith(r, uid, accountId)) });
  const uids = [...Object.keys(USERS), "nobody"];
  const accounts = ["S1", "S2", "ORPHAN", "NOPE"];
  const needs = [
    { module: "contacts", action: "view" },
    { module: "contacts", action: "create" },
    { module: "contacts", action: "edit" },
    { module: "contacts", action: "delete" },
    { module: "contacts", action: "create", extra: ["import"] },
    { module: "contacts", action: "edit", boxes: [["contacts", "bulk_actions", "run bulk actions"]] },
  ];

  /** Every user x sub-account x need: the decision (and its message) equals the one on the Firestore-shaped fixture. */
  async function compareAll(extra = {}) {
    const r = read();
    let n = 0;
    for (const uid of uids) {
      for (const accountId of accounts) {
        const pg = await pgCtx(r, uid, accountId);
        const fx = fixtureCtx(uid, accountId, { locks: { users: false, all: false, ...(extra.locks?.[accountId] || {}) }, maintenance: extra.maintenance || false });
        for (const need of needs) {
          assert.deepEqual(authorize(pg, need), authorize(fx, need), `${uid} ${accountId} ${JSON.stringify(need)}`);
          n += 1;
        }
        assert.deepEqual(checkStaffBox(pg, "contacts", "delete_contacts", "delete"), checkStaffBox(fx, "contacts", "delete_contacts", "delete"), `${uid} ${accountId} box`);
        assert.equal(seesOnlyAssigned(pg), seesOnlyAssigned(fx), `${uid} ${accountId} assigned`);
        assert.equal(isAdminOf(pg.profile, uid, accountId, pg.subAccount), isAdminOf(fx.profile, uid, accountId, fx.subAccount), `${uid} ${accountId} admin`);
      }
    }
    return n;
  }

  test("no locks, no maintenance: identical decisions in every case", async () => {
    const n = await compareAll();
    assert.equal(n, uids.length * accounts.length * needs.length);
  });

  test("TenantLock markers and maintenance mode read from PostgreSQL give the same decisions", async () => {
    await tenancy.setTenantLock(db.pool, "S1", true, "sub_account");
    await tenancy.setTenantLock(db.pool, "S2", true, "agency");
    await tenancy.setTenantLock(db.pool, "S2__all", true, "agency");
    await tenancy.upsertPlatformSetting(db.pool, "platform_config", { maintenanceMode: true });
    try {
      await compareAll({ locks: { S1: { users: true }, S2: { users: true, all: true } }, maintenance: true });
      // Spot checks against the Firebase behaviour.
      const r = read();
      assert.equal(authorize(await pgCtx(r, "staff", "S1"), { action: "view" }).code, "locked");
      assert.equal(authorize(await pgCtx(r, "agencyOwner", "S1"), { action: "view" }).ok, true);
      assert.equal(authorize(await pgCtx(r, "agencyOwner", "S1"), { action: "edit" }).code, "maintenance");
      assert.equal(authorize(await pgCtx(r, "otherOwner", "S2"), { action: "view" }).code, "locked");
      assert.equal(authorize(await pgCtx(r, "platform", "S2"), { action: "edit" }).ok, true);
    } finally {
      for (const id of ["S1", "S2", "S2__all"]) await tenancy.setTenantLock(db.pool, id, false);
      await tenancy.upsertPlatformSetting(db.pool, "platform_config", { maintenanceMode: false });
    }
  });

  test("a role change applies once the cache entry expires (DECISIONS.md #5)", async () => {
    const identity = createFirebaseIdentity({ firebaseProjectId: "nirantarcrm", profileTtlMs: 200 }, { pool: db.pool, fetchCerts: async () => ({ keys: {} }) });
    const before = await identity.loadAccess("staff", "S1");
    assert.equal(authorize({ uid: "staff", token: { uid: "staff" }, accountId: "S1", ...before }, { action: "edit" }).ok, true);
    await tenancy.upsertUserDoc(db.pool, "staff", { ...USERS.staff, role: "viewer" });
    try {
      const cached = await identity.loadAccess("staff", "S1");
      assert.equal(cached.profile.role, "staff", "within the TTL the cached profile is used");
      await new Promise((res) => setTimeout(res, 250));
      const fresh = await identity.loadAccess("staff", "S1");
      assert.equal(fresh.profile.role, "viewer");
      assert.equal(authorize({ uid: "staff", token: { uid: "staff" }, accountId: "S1", ...fresh }, { action: "edit" }).ok, false);
    } finally {
      await tenancy.upsertUserDoc(db.pool, "staff", USERS.staff);
    }
  });
});

describe("Firebase ID tokens: Google public keys only", () => {
  const PROJECT = "nirantarcrm";
  const k1 = generateKeyPairSync("rsa", { modulusLength: 2048 });
  const k2 = generateKeyPairSync("rsa", { modulusLength: 2048 });
  const pem = (k) => k.publicKey.export({ type: "spki", format: "pem" });
  const nowS = 1_790_000_000;
  const b64 = (o) => Buffer.from(JSON.stringify(o)).toString("base64url");
  function jwt(claims = {}, { kid = "k1", key = k1.privateKey, alg = "RS256" } = {}) {
    const body = { iss: `https://securetoken.google.com/${PROJECT}`, aud: PROJECT, sub: "user1", iat: nowS - 60, exp: nowS + 3000, auth_time: nowS - 60, email: "u@example.test", email_verified: true, ...claims };
    const head = `${b64({ alg, kid, typ: "JWT" })}.${b64(body)}`;
    return `${head}.${sign("RSA-SHA256", Buffer.from(head), key).toString("base64url")}`;
  }
  function verifier(keys = { k1: pem(k1) }) {
    const calls = { n: 0 };
    const current = { keys };
    const verify = createTokenVerifier({ projectId: PROJECT, now: () => nowS * 1000, fetchCerts: async () => { calls.n += 1; return { keys: current.keys, maxAgeMs: 3600_000 }; } });
    return { verify, calls, current };
  }

  test("a valid token -> claims with uid; keys fetched once and reused", async () => {
    const { verify, calls } = verifier();
    const t = await verify(jwt());
    assert.equal(t.uid, "user1");
    assert.equal(t.email_verified, true);
    await verify(jwt({ sub: "user2" }));
    assert.equal(calls.n, 1);
  });

  test("refused: other project, wrong issuer, expired, future iat, no sub, bad signature, alg none, garbage", async () => {
    const { verify } = verifier();
    const bad = [
      jwt({ aud: "other-project" }),
      jwt({ iss: "https://securetoken.google.com/other-project" }),
      jwt({ exp: nowS - 10 }),
      jwt({ iat: nowS + 600 }),
      jwt({ auth_time: nowS + 600 }),
      jwt({ sub: "" }),
      jwt({}, { key: k2.privateKey }),
      jwt({}, { alg: "none" }),
      "not.a.token",
      "",
    ];
    for (const t of bad) await assert.rejects(verify(t), undefined, t.slice(0, 40));
  });

  test("an unknown kid refetches the keys once (Google rotated them)", async () => {
    const { verify, calls, current } = verifier();
    await verify(jwt());
    current.keys = { k1: pem(k1), k2: pem(k2) };
    const t = await verify(jwt({ sub: "rotated" }, { kid: "k2", key: k2.privateKey }));
    assert.equal(t.uid, "rotated");
    assert.equal(calls.n, 2);
    await assert.rejects(verify(jwt({}, { kid: "k3" })));
  });
});

describe("tenancy routes", () => {
  let app;
  // Real PostgreSQL tenancy (no cache) behind a test token scheme: "tok:<uid>" / "vtok:<uid>:<email>" (verified email).
  const identity = {
    async verifyToken(t) {
      if (t.startsWith("tok:")) return { uid: t.slice(4), email: `${t.slice(4)}@example.test` };
      if (t.startsWith("vtok:")) { const [, uid, email] = t.split(":"); return { uid, email, email_verified: true }; }
      if (t.startsWith("chat:")) return { uid: `chat_${t.slice(5)}`, chat_session: true };
      throw new Error("bad token");
    },
    loadAccess: (uid, accountId) => loadAccessWith(createTenancyReader(db.pool, 0), uid, accountId),
  };

  before(async () => {
    app = buildApp({ pool: db.pool, identity, hub: null, config: { logger: false, streamSecret: "s" } });
    await app.ready();
  });
  after(async () => { await app?.close(); });

  const get = (url, uid, headers = {}) => app.inject({ method: "GET", url, headers: { ...(uid ? auth(uid) : {}), ...headers } });
  const ids = (r) => r.json().subAccounts.map((s) => s.id).sort();

  test("GET /v1/me: profile as the Firestore document + the switcher list per role", async () => {
    const me = await get("/v1/me", "subAdmin");
    assert.equal(me.statusCode, 200, me.body);
    assert.deepEqual(me.json().profile, { ...USERS.subAdmin, id: "subAdmin" });
    assert.deepEqual(ids(me), ["S1"]);
    assert.deepEqual(me.json().agencies.map((a) => a.id), ["A1"]);
    assert.equal(me.json().maintenance, false);
    const s1 = me.json().subAccounts[0];
    assert.equal(s1.name, "Sub One");
    assert.equal(s1.city, "Pune");
    assert.equal(s1.settings, undefined, "summaries only");

    assert.deepEqual(ids(await get("/v1/me", "platform")), ["ORPHAN", "S1", "S2"]);
    assert.deepEqual(ids(await get("/v1/me?agency_id=A2", "platform")), ["S2"]);
    assert.deepEqual((await get("/v1/me", "platform")).json().agencies.map((a) => a.id), ["A1", "A2"]);
    assert.deepEqual(ids(await get("/v1/me", "agencyOwner")), ["S1"]);
    assert.deepEqual(ids(await get("/v1/me", "otherOwner")), ["S2"]);
    assert.deepEqual(ids(await get("/v1/me", "owner1")), ["S1"]); // owner_uid
    assert.deepEqual(ids(await get("/v1/me", "invited")), ["S1"]); // cross-agency invitation
    assert.deepEqual(ids(await get("/v1/me", "unassigned")), []);
    // "disabled in this sub-account" still lists it in Firebase too when it is in assigned_subaccounts (the switcher
    // filters only the subaccount_access ids); opening it is refused (see /v1/accounts/:id below).
    assert.deepEqual(ids(await get("/v1/me", "suspended")), ["S1"]);
  });

  test("GET /v1/me: verified owner_email adds the sub-account; unverified does not", async () => {
    const verified = await app.inject({ method: "GET", url: "/v1/me", headers: { authorization: "Bearer vtok:unassigned:MailOwner@example.test" } });
    assert.deepEqual(ids(verified), ["S2"]);
    const plain = await app.inject({ method: "GET", url: "/v1/me", headers: { authorization: "Bearer tok:unassigned" } });
    assert.deepEqual(ids(plain), []);
  });

  test("GET /v1/me: pending profile, no profile, website chat, no token", async () => {
    const pending = (await get("/v1/me", "pending")).json();
    assert.equal(pending.profile.status, "pending");
    assert.deepEqual([pending.agencies, pending.subAccounts], [[], []]);
    const none = (await get("/v1/me", "nobody")).json();
    assert.equal(none.profile, null);
    const chat = await app.inject({ method: "GET", url: "/v1/me", headers: { authorization: "Bearer chat:x" } });
    assert.equal(chat.statusCode, 403);
    assert.equal((await get("/v1/me", null)).statusCode, 401);
  });

  test("GET /v1/accounts/:id: the document, locks and whether it can be opened", async () => {
    const r = await get("/v1/accounts/S1", "staff");
    assert.equal(r.statusCode, 200, r.body);
    const body = r.json();
    assert.equal(body.subAccount.name, "Sub One");
    assert.deepEqual(body.subAccount.settings, { auto_missed_call_text_back: true });
    assert.deepEqual(body.locks, { users: false, all: false });
    assert.deepEqual(body.access, { ok: true });

    assert.equal((await get("/v1/accounts/S1", "outsider")).statusCode, 403);
    assert.equal((await get("/v1/accounts/S1", "unassigned")).statusCode, 403);
    assert.equal((await get("/v1/accounts/S1", "pending")).statusCode, 403);
    assert.equal((await get("/v1/accounts/NOPE", "platform")).statusCode, 404);
    assert.equal((await get("/v1/accounts/ORPHAN", "platform")).statusCode, 200);
    assert.equal((await get("/v1/accounts/ORPHAN", "agencyOwner")).statusCode, 403);
    assert.equal((await get("/v1/accounts/S1", "invited")).statusCode, 200);
    assert.equal((await get("/v1/accounts/bad id!", "platform")).statusCode, 400);

    const suspended = (await get("/v1/accounts/S1", "suspended")).json();
    assert.equal(suspended.access.ok, false);
    assert.equal(suspended.access.code, "permission-denied");

    await tenancy.setTenantLock(db.pool, "S1", true, "sub_account");
    try {
      const locked = (await get("/v1/accounts/S1", "staff")).json();
      assert.deepEqual(locked.locks, { users: true, all: false });
      assert.equal(locked.access.code, "locked");
      assert.equal((await get("/v1/accounts/S1", "agencyOwner")).json().access.ok, true);
      // The contacts routes use the same PostgreSQL locks.
      assert.equal((await get("/v1/accounts/S1/contacts", "staff")).statusCode, 423);
      assert.equal((await get("/v1/accounts/S1/contacts", "agencyOwner")).statusCode, 200);
    } finally {
      await tenancy.setTenantLock(db.pool, "S1", false);
    }
  });

  test("GET /v1/agencies/:id: platform admins and the agency's own active users", async () => {
    assert.equal((await get("/v1/agencies/A1", "staff")).json().agency.name, "Agency One");
    assert.equal((await get("/v1/agencies/A2", "platform")).statusCode, 200);
    assert.equal((await get("/v1/agencies/A1", "outsider")).statusCode, 403);
    assert.equal((await get("/v1/agencies/A1", "pending")).statusCode, 403);
    assert.equal((await get("/v1/agencies/NOPE", "platform")).statusCode, 404);
  });

  test("contacts routes with PostgreSQL tenancy: access as before", async () => {
    assert.equal((await get("/v1/accounts/S1/contacts", "staff")).statusCode, 200);
    assert.equal((await get("/v1/accounts/S1/contacts", "outsider")).statusCode, 403);
    assert.equal((await get("/v1/accounts/NOPE/contacts", "agencyOwner")).statusCode, 404);
    const create = await app.inject({ method: "POST", url: "/v1/accounts/S1/contacts", headers: auth("viewer"), payload: { first_name: "X" } });
    assert.equal(create.statusCode, 403);
  });
});
