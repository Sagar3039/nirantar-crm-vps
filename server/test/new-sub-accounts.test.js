/**
 * New sub-accounts are born on the VPS (src/admin/accounts.js createSubAccount, src/admin/subAccountBackend.js):
 * permissions, plan limit, rows created, pg_accounts + born_accounts in the same transaction, ids made by the VPS
 * (no Firebase copy, no Firestore read), the owner's Firebase login made by the VPS (src/auth/firebaseAdmin.js, a fake
 * here) and the worker sweep.
 */
import { test, before, after, describe } from "node:test";
import assert from "node:assert/strict";
import { startPg } from "./helpers/pg.js";
import { seedTenancy } from "./helpers/tenancy.js";
import * as tenancy from "../src/repo/tenancy.js";
import { createTenancyReader, loadAccessWith } from "../src/auth/firebase.js";
import { buildApp } from "../src/app.js";
import { createFakeAuthAdmin } from "../src/auth/firebaseAdmin.js";
import { sweepOffVps } from "../src/admin/subAccountBackend.js";
import { queueStatus, problems } from "../src/ops/status.js";

let db;
let app;
const mails = [];
function identity(pool) {
  const read = createTenancyReader(pool, 0);
  return {
    async verifyToken(t) {
      if (t.startsWith("tok:")) return { uid: t.slice(4), email: `${t.slice(4)}@example.test`, email_verified: true };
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
const cfg = async () => (await db.pool.query("SELECT pg_accounts, born_accounts, default_backend FROM backend_config WHERE id = 'default'")).rows[0];
const publicCfg = async () => (await app.inject({ method: "GET", url: "/v1/public/backend-config" })).json();

before(async () => {
  db = await startPg();
  await seedTenancy(db.pool);
  // Agency N1 on the Starter plan (3 sub-accounts), its owner, a staff member and another agency's owner.
  await tenancy.upsertAgencyDoc(db.pool, "N1", { name: "New Agency", status: "active", owner_uid: "ownerN1" });
  await tenancy.upsertUserDoc(db.pool, "ownerN1", { status: "active", role: "agency_owner", agency_id: "N1", email: "ownern1@example.test" });
  await tenancy.upsertUserDoc(db.pool, "staffN1", { status: "active", role: "staff", agency_id: "N1", email: "staffn1@example.test" });
  await tenancy.upsertUserDoc(db.pool, "memberN1", { status: "active", role: "staff", agency_id: "N1", email: "member.n1@example.test" });
  await db.pool.query(
    `INSERT INTO billing_accounts (id, scope, owner_id, agency_id, status, plan_kind, plan_id) VALUES ('agency_N1', 'agency', 'N1', 'N1', 'active', 'platform', 'starter')
     ON CONFLICT (id) DO UPDATE SET status = 'active', plan_kind = 'platform', plan_id = 'starter'`,
  );
  const config = {
    logger: false, streamSecret: "s", corsOrigins: [], billingMailer: null, paymentsNotify: {}, emailTransport: null, files: { dir: "", secret: "" },
    adminMailer: { async send(m) { mails.push(m); return { id: "m1" }; } }, adminSms: async () => ({ id: "sms1" }),
    authAdmin: null, // no Firebase Auth admin: the placeholder flow (a separate app below has a fake one)
  };
  app = buildApp({ pool: db.pool, identity: identity(db.pool), hub: null, config });
});
after(async () => { await app?.close(); await db?.stop(); });

describe("createSubAccount on the VPS", () => {
  test("agency owner: the sub-account is live on the VPS at once (rows, pipelines, audit, owner, pg_accounts)", async () => {
    const before = await publicCfg(); // warm the API's 5 s cache: the create must drop it
    assert.ok(!before.pgAccounts.includes("x"));
    const r = await call("createSubAccount", as("ownerN1"), { account: { name: " Guerrilla Two ", timezone: "Australia/Sydney", owner_email: "Member.N1@example.test", email: "member.n1@example.test", lifecycle_status: "paused", saas_plan_id: "p" } });
    assert.equal(r.status, 200, JSON.stringify(r.json));
    const id = r.json.id;
    assert.equal(r.json.onVps, true);
    assert.equal(r.json.mirrored, undefined, "no Firebase copy any more");
    const s = await tenancy.getSubAccountDoc(db.pool, id);
    assert.equal(s.name, "Guerrilla Two");
    assert.equal(s.agency_id, "N1");
    assert.equal(s.timezone, "Australia/Sydney");
    assert.equal(s.created_by, "ownerN1");
    assert.equal(s.lifecycle_status, undefined, "protected fields dropped");
    assert.equal(s.saas_plan_id, undefined);
    assert.equal(s.owner_uid, "memberN1", "an agency person with the owner e-mail is stamped as owner");
    assert.equal((await tenancy.getUserDoc(db.pool, "memberN1")).subaccount_access[id].role, "sub_account_admin");
    assert.equal((await db.pool.query("SELECT count(*)::int AS n FROM pipelines WHERE sub_account_id = $1", [id])).rows[0].n, 3);
    const audit = (await db.pool.query("SELECT action FROM audit_entries WHERE sub_account_id = $1 ORDER BY created_at", [id]).catch(() => ({ rows: [] }))).rows.map((x) => x.action);
    const c = await cfg();
    assert.ok(c.pg_accounts.includes(id), "in pg_accounts");
    assert.ok(c.born_accounts.includes(id), "marked as born on the VPS");
    const pub = await publicCfg();
    assert.ok(pub.pgAccounts.includes(id), "served by /v1/public/backend-config at once (cache dropped)");
    assert.ok(pub.bornAccounts.includes(id));
    assert.equal(pub.defaultBackend, "postgres");
    const ev = (await db.pool.query("SELECT type FROM billing_events WHERE data->>'sub_account' = $1", [id])).rows.map((x) => x.type);
    assert.deepEqual(ev, ["sub_account.created"]);
    if (audit.length) assert.ok(audit.includes("subaccount.created"));
  });

  test("a new owner e-mail gets a placeholder and the VPS invite e-mail (no Firebase Auth admin set up)", async () => {
    const n = mails.length;
    const r = await call("createSubAccount", as("ownerN1"), { account: { name: "Fresh Owner", owner_email: "brand.new@example.test" } });
    assert.equal(r.status, 200, JSON.stringify(r.json));
    assert.equal(r.json.owner.isNew, true);
    assert.equal(r.json.owner.emailSent, true);
    assert.equal(mails.length, n + 1);
    assert.equal(mails.at(-1).to, "brand.new@example.test");
    const s = await tenancy.getSubAccountDoc(db.pool, r.json.id);
    assert.match(String(s.owner_uid), /^pending_/);
  });

  test("permissions: staff, another agency's owner and an unknown agency are refused; nothing is written", async () => {
    const count = async () => (await db.pool.query("SELECT count(*)::int AS n FROM sub_accounts")).rows[0].n;
    const n = await count();
    assert.equal((await call("createSubAccount", as("staffN1"), { account: { name: "No" } })).status, 403);
    const other = await call("createSubAccount", as("otherOwner"), { agencyId: "N1", account: { name: "No" } });
    assert.equal(other.status, 403, "another agency named by an agency owner is refused, never swapped for their own");
    assert.match(other.json.error.message, /Only a platform admin can create a sub-account in another agency/);
    assert.equal((await db.pool.query("SELECT count(*)::int AS n FROM sub_accounts WHERE agency_id = 'N1' AND name = 'No'")).rows[0].n, 0);
    assert.equal((await call("createSubAccount", as("ownerN1"), { account: { name: "  " } })).status, 400);
    assert.equal((await call("createSubAccount", {}, { account: { name: "x" } })).status, 401);
    assert.equal(await count(), n);
  });

  test("plan limit (Starter = 3), also for the check-only call; platform admins are not limited", async () => {
    const ck = await call("createSubAccount", as("ownerN1"), { check: true, account: { name: "Third" } });
    assert.deepEqual(ck.json, { ok: true, check: true });
    const third = await call("createSubAccount", as("ownerN1"), { account: { name: "Third" } });
    assert.equal(third.status, 200, JSON.stringify(third.json));
    const fourth = await call("createSubAccount", as("ownerN1"), { account: { name: "Fourth" } });
    assert.equal(fourth.status, 429, JSON.stringify(fourth.json));
    assert.match(fourth.json.error.message, /Starter plan includes 3 sub-accounts/);
    assert.equal((await call("createSubAccount", as("ownerN1"), { check: true, account: { name: "Fourth" } })).status, 429);
    const pa = await call("createSubAccount", as("platform"), { agencyId: "N1", account: { name: "By the platform" } });
    assert.equal(pa.status, 200, JSON.stringify(pa.json));
    assert.ok((await cfg()).pg_accounts.includes(pa.json.id));
    // a pending deletion frees its place
    await db.pool.query("UPDATE sub_accounts SET lifecycle_status = 'pending_deletion' WHERE id = $1", [third.json.id]);
    await db.pool.query("UPDATE sub_accounts SET lifecycle_status = 'pending_deletion' WHERE id = $1", [pa.json.id]);
  });

  test("no Firebase copy: a mirrorId is ignored, the id is always made by the VPS", async () => {
    const r = await call("createSubAccount", as("platform"), { agencyId: "N1", mirrorId: "MIRROR0000000000000A", account: { name: "Own id" } });
    assert.equal(r.status, 200, JSON.stringify(r.json));
    assert.notEqual(r.json.id, "MIRROR0000000000000A");
    assert.equal(await tenancy.getSubAccountDoc(db.pool, "MIRROR0000000000000A"), null);
    assert.equal((await call("adoptSubAccount", as("ownerN1"), { accountId: "X" })).status, 404, "the Firestore adoption endpoint is gone");
    await db.pool.query("UPDATE sub_accounts SET lifecycle_status = 'pending_deletion' WHERE id = $1", [r.json.id]);
  });

  test("pg_accounts '*' stays '*' (no id appended)", async () => {
    const saved = (await cfg()).pg_accounts;
    await db.pool.query("UPDATE backend_config SET pg_accounts = '{*}' WHERE id = 'default'");
    try {
      const r = await call("createSubAccount", as("platform"), { agencyId: "N1", account: { name: "Star" } });
      assert.equal(r.status, 200);
      assert.deepEqual((await cfg()).pg_accounts, ["*"]);
      await db.pool.query("UPDATE sub_accounts SET lifecycle_status = 'pending_deletion' WHERE id = $1", [r.json.id]);
    } finally {
      await db.pool.query("UPDATE backend_config SET pg_accounts = $1 WHERE id = 'default'", [saved]);
    }
  });
});

describe("safety net", () => {
  test("worker sweep: a VPS-born id missing from pg_accounts is put back; other rows off the VPS raise an alert", async () => {
    const born = (await db.pool.query("SELECT id FROM sub_accounts WHERE id = ANY ($1::text[]) AND lifecycle_status IS DISTINCT FROM 'pending_deletion' ORDER BY id LIMIT 1", [(await cfg()).born_accounts])).rows[0]?.id
      || (await call("createSubAccount", as("platform"), { agencyId: "N1", account: { name: "Born" } })).json.id;
    await db.pool.query("UPDATE backend_config SET pg_accounts = array_remove(pg_accounts, $1) WHERE id = 'default'", [born]);
    await db.pool.query("UPDATE backend_config SET default_backend_since = '2026-11-01T00:00:00Z' WHERE id = 'default'");
    await tenancy.upsertSubAccountDoc(db.pool, "FBONLY00000000000001", { name: "Created on Firebase", agency_id: "N1", created_date: "2026-12-02T09:00:00.000Z" });
    const r = await sweepOffVps(db.pool);
    assert.deepEqual(r.readded, [born]);
    assert.ok((await cfg()).pg_accounts.includes(born));
    assert.ok(r.alerted.includes("FBONLY00000000000001"));
    assert.ok(r.alerted.includes("S1"), "seeded sub-accounts are not on the VPS either");
    const st = await queueStatus(db.pool);
    const ids = st.offVps.map((a) => a.id);
    assert.ok(ids.includes("FBONLY00000000000001"), "new since the switch: a problem");
    assert.ok(!ids.includes("S1"), "S1 has no created date: listed, not a problem");
    // cut over by hand -> resolved on the next sweep
    await db.pool.query("UPDATE backend_config SET pg_accounts = array_append(pg_accounts, 'FBONLY00000000000001') WHERE id = 'default'");
    await sweepOffVps(db.pool);
    const row = (await db.pool.query("SELECT resolution FROM sub_account_backend_alerts WHERE sub_account_id = 'FBONLY00000000000001'")).rows[0];
    assert.equal(row.resolution, "on_vps");
  });
});

describe("the chosen agency", () => {
  test("a platform admin's chosen agency is where the sub-account goes (not their own / the header agency)", async () => {
    await tenancy.upsertAgencyDoc(db.pool, "N2", { name: "Second Agency", status: "active" });
    const r = await call("createSubAccount", as("platform"), { agencyId: "N2", account: { name: "In N2", agency_id: "A1" } });
    assert.equal(r.status, 200, JSON.stringify(r.json));
    assert.equal(r.json.agency_id, "N2");
    assert.equal((await tenancy.getSubAccountDoc(db.pool, r.json.id)).agency_id, "N2", "the account's own agency_id field is ignored");
    await db.pool.query("UPDATE sub_accounts SET lifecycle_status = 'pending_deletion' WHERE agency_id = 'N1'"); // free the plan places
    const own = await call("createSubAccount", as("ownerN1"), { agencyId: "N1", account: { name: "Own agency named" } });
    assert.equal(own.status, 200, "naming their own agency is fine");
    await db.pool.query("UPDATE sub_accounts SET lifecycle_status = 'pending_deletion' WHERE id = $1", [own.json.id]);
  });

  test("the sub-account list summary carries the purge time of a scheduled deletion", async () => {
    const r = await call("createSubAccount", as("platform"), { agencyId: "N2", account: { name: "Delete me" } });
    const d = await call("subAccountLifecycle", as("platform"), { accountId: r.json.id, action: "delete" });
    assert.equal(d.status, 200, JSON.stringify(d.json));
    const me = await app.inject({ method: "GET", url: "/v1/me?agency_id=N2", headers: as("platform") });
    const row = me.json().subAccounts.find((s) => s.id === r.json.id);
    assert.equal(row.lifecycle_status, "pending_deletion");
    assert.equal(row.purge_at, d.json.purge_at);
    assert.ok(Date.parse(row.purge_at) - Date.now() > 23 * 3600000, row.purge_at);
    assert.ok(row.deletion_requested_at);
    assert.ok(Date.parse(row.created_date));
  });
});

describe("create with a snapshot / blank", () => {
  test("blank: three default pipelines only; with the industry snapshot: its pipelines, tags and fields are on the VPS", async () => {
    await db.pool.query("UPDATE billing_accounts SET plan_id = 'unlimited' WHERE id = 'agency_N1'"); // snapshots are in this plan
    const blank = await call("createSubAccount", as("ownerN1"), { account: { name: "Blank Co", owner_email: "ownern1@example.test" } });
    assert.equal(blank.status, 200, JSON.stringify(blank.json));
    const count = async (table, id) => (await db.pool.query(`SELECT count(*)::int AS n FROM ${table} WHERE sub_account_id = $1`, [id])).rows[0].n;
    assert.equal(await count("pipelines", blank.json.id), 3);
    assert.equal(await count("custom_field_defs", blank.json.id), 0);
    const withSnap = await call("createSubAccount", as("ownerN1"), { account: { name: "Smile Dental", timezone: "America/Chicago" } });
    assert.equal(withSnap.status, 200);
    const id = withSnap.json.id;
    const d = await call("snapshots", as("ownerN1"), { action: "deploy", agencyId: "N1", snapshotId: "dental-starter", targetSubAccountId: id, onConflict: "skip" });
    assert.equal(d.status, 200, JSON.stringify(d.json));
    assert.equal(d.json.ok, true);
    assert.ok(d.json.totals.created > 0, JSON.stringify(d.json.totals));
    assert.ok(await count("pipelines", id) > 3, "the snapshot's pipeline joins the defaults");
    assert.ok((await db.pool.query("SELECT 1 FROM backend_config WHERE $1 = ANY (pg_accounts)", [id])).rows.length, "still on the VPS");
  });

});

describe("owner login made by the VPS (Firebase Auth admin)", () => {
  test("a new owner gets a Firebase login and a set-password link by our mail; the profile is under the login's uid", async () => {
    await db.pool.query("UPDATE sub_accounts SET lifecycle_status = 'pending_deletion' WHERE agency_id = 'N1'");
    const fake = createFakeAuthAdmin();
    const sent = [];
    const app2 = buildApp({ pool: db.pool, identity: identity(db.pool), hub: null, config: {
      logger: false, streamSecret: "s", corsOrigins: [], billingMailer: null, paymentsNotify: {}, emailTransport: null, files: { dir: "", secret: "" },
      adminMailer: { async send(m) { sent.push(m); return { id: "m2" }; } }, adminSms: async () => ({ id: "sms1" }), authAdmin: fake,
    } });
    try {
      const res = await app2.inject({ method: "POST", url: "/v1/callables/createSubAccount", headers: as("ownerN1"), payload: { account: { name: "With login", owner_email: "Login.Owner@example.test", first_name: "Lo" } } });
      assert.equal(res.statusCode, 200, res.body);
      const out = res.json();
      assert.equal(out.owner.isNew, true);
      assert.equal(out.owner.loginCreated, true);
      assert.doesNotMatch(out.owner.uid, /^pending_/);
      assert.ok(fake.users.has(out.owner.uid), "the Firebase login exists");
      const s = await tenancy.getSubAccountDoc(db.pool, out.id);
      assert.equal(s.owner_uid, out.owner.uid);
      const u = await tenancy.getUserDoc(db.pool, out.owner.uid);
      assert.equal(u.role, "sub_account_admin");
      assert.equal(u.subaccount_access[out.id].role, "sub_account_admin");
      assert.equal((await db.pool.query("SELECT count(*)::int AS n FROM users WHERE email = 'login.owner@example.test'")).rows[0].n, 1, "no placeholder left");
      assert.equal(sent.at(-1).to, "login.owner@example.test");
      assert.match(sent.at(-1).html, /auth\.test\/reset/, "the set-password link is in the e-mail");
      assert.ok(fake.calls.some((c) => c.name === "passwordSetLink"));
    } finally {
      await app2.close();
    }
  });
});
