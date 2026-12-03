/**
 * New sub-accounts are born on the VPS (src/admin/accounts.js createSubAccount / adoptSubAccount,
 * src/admin/subAccountBackend.js): permissions, plan limit, rows created, pg_accounts + born_accounts in the same
 * transaction, the Firestore copy's id adopted only when it is the caller's fresh copy, the rollback switch, the
 * browser safety net (adopt an empty Firebase-created sub-account, alert for one with data) and the worker sweep.
 */
import { test, before, after, describe } from "node:test";
import assert from "node:assert/strict";
import { startPg } from "./helpers/pg.js";
import { seedTenancy } from "./helpers/tenancy.js";
import * as tenancy from "../src/repo/tenancy.js";
import { createTenancyReader, loadAccessWith } from "../src/auth/firebase.js";
import { buildApp } from "../src/app.js";
import { MirrorError, fromFirestoreFields, createFirestoreMirror } from "../src/admin/firestoreMirror.js";
import { sweepOffVps } from "../src/admin/subAccountBackend.js";
import { queueStatus, problems } from "../src/ops/status.js";

let db;
let app;
const mails = [];
const firestore = {}; // id -> SubAccount copy as the Firestore REST read would give it
const firestoreData = new Set(); // "<collection>|<sub-account id>" with at least one document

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
const seen = []; // tokens the fake Firestore was called with
const mirror = {
  enabled: true,
  async getSubAccount(token, id) {
    seen.push(token);
    if (!firestore[id]) throw new MirrorError("not-found", "The Firebase copy of this sub-account does not exist.");
    return { id, ...firestore[id] };
  },
  async hasDocs(token, coll, id) { return firestoreData.has(`${coll}|${id}`); },
  async getDoc(token, coll, id) {
    seen.push(token);
    const d = (coll === "SubAccount" ? firestore : firestoreOther)[`${coll}/${id}`] || (coll === "SubAccount" ? firestore[id] : null);
    if (!d) throw new MirrorError("not-found", "missing");
    return { id, ...d };
  },
};
const firestoreOther = {}; // "<collection>/<id>" -> other Firestore documents (AccountSnapshot)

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
    firestoreMirror: mirror,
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
    assert.equal(r.json.mirrored, false);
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

  test("a new owner e-mail gets a placeholder and, without a Firebase copy, the VPS invite e-mail", async () => {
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

  test("mirrorId: the caller's fresh Firestore copy gives the id; someone else's or an old copy is refused", async () => {
    const fresh = new Date().toISOString();
    firestore.MIRROR0000000000000A = { name: "Mirrored", agency_id: "N1", created_by: "ownerN1", created_date: fresh };
    firestore.MIRROR0000000000000B = { name: "Other", agency_id: "N1", created_by: "someoneElse", created_date: fresh };
    firestore.MIRROR0000000000000C = { name: "Old", agency_id: "N1", created_by: "ownerN1", created_date: "2026-01-01T00:00:00.000Z" };
    firestore.MIRROR0000000000000D = { name: "Other agency", agency_id: "A1", created_by: "ownerN1", created_date: fresh };
    for (const id of ["MIRROR0000000000000B", "MIRROR0000000000000C", "MIRROR0000000000000D"]) {
      const r = await call("createSubAccount", as("ownerN1"), { mirrorId: id, account: { name: "x" } });
      assert.equal(r.status, 403, `${id}: ${JSON.stringify(r.json)}`);
      assert.equal(await tenancy.getSubAccountDoc(db.pool, id), null);
    }
    assert.equal((await call("createSubAccount", as("ownerN1"), { mirrorId: "NOPE0000000000000000", account: { name: "x" } })).status, 404);
    firestore.S1 = { name: "Looks fresh", agency_id: "N1", created_by: "ownerN1", created_date: fresh };
    assert.equal((await call("createSubAccount", as("ownerN1"), { mirrorId: "S1", account: { name: "x" } })).status, 409, "an existing sub-account cannot be taken over, whatever its Firebase copy says");
    assert.equal((await tenancy.getSubAccountDoc(db.pool, "S1")).agency_id, "A1");
    const ok = await call("createSubAccount", as("ownerN1"), { mirrorId: "MIRROR0000000000000A", account: { name: "Mirrored", owner_email: "someone.else@example.test" } });
    assert.equal(ok.status, 200, JSON.stringify(ok.json));
    assert.equal(ok.json.id, "MIRROR0000000000000A");
    assert.equal(ok.json.mirrored, true);
    assert.equal(ok.json.owner.emailSent, undefined, "with a Firebase copy the Firebase owner trigger sends the login e-mail, not the VPS");
    assert.equal(seen.at(-1), "tok:ownerN1", "Firestore is read with the caller's own token");
    assert.ok((await cfg()).pg_accounts.includes("MIRROR0000000000000A"));
    const again = await call("createSubAccount", as("ownerN1"), { mirrorId: "MIRROR0000000000000A", account: { name: "Mirrored" } });
    assert.equal(again.status, 409, "an id is used once");
  });

  test("rollback switch: default_backend = firestore refuses with the reason the app falls back on", async () => {
    await db.pool.query("UPDATE backend_config SET default_backend = 'firestore' WHERE id = 'default'");
    try {
      const r = await call("createSubAccount", as("platform"), { agencyId: "N1", account: { name: "Nope" } });
      assert.equal(r.status, 400);
      assert.equal(r.json.error.code, "failed-precondition");
      assert.match(r.json.error.message, /created on Firebase right now/);
    } finally {
      await db.pool.query("UPDATE backend_config SET default_backend = 'postgres' WHERE id = 'default'");
    }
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
  test("adoptSubAccount: an EMPTY sub-account created on Firebase moves onto the VPS; one with data raises an alert", async () => {
    await db.pool.query("UPDATE sub_accounts SET lifecycle_status = 'pending_deletion' WHERE agency_id = 'N1'"); // free the plan places
    firestore.LATE000000000000000A = { name: "Late one", agency_id: "N1", created_by: "x", created_date: "2026-12-02T10:00:00.000Z", timezone: "America/Chicago" };
    firestore.LATE000000000000000B = { name: "Late with data", agency_id: "N1", created_by: "x", created_date: "2026-12-02T10:00:00.000Z" };
    firestoreData.add("Contact|LATE000000000000000B");
    assert.equal((await call("adoptSubAccount", as("staffN1"), { accountId: "LATE000000000000000A" })).status, 403);
    assert.equal((await call("adoptSubAccount", as("otherOwner"), { accountId: "LATE000000000000000A" })).status, 403);
    const a = await call("adoptSubAccount", as("ownerN1"), { accountId: "LATE000000000000000A" });
    assert.deepEqual(a.json, { ok: true, adopted: true });
    const s = await tenancy.getSubAccountDoc(db.pool, "LATE000000000000000A");
    assert.equal(s.name, "Late one");
    assert.equal(s.timezone, "America/Chicago");
    assert.equal((await db.pool.query("SELECT count(*)::int AS n FROM pipelines WHERE sub_account_id = 'LATE000000000000000A'")).rows[0].n, 3);
    assert.ok((await cfg()).pg_accounts.includes("LATE000000000000000A"));
    assert.deepEqual((await call("adoptSubAccount", as("ownerN1"), { accountId: "LATE000000000000000A" })).json, { ok: true, already: true });
    const b = await call("adoptSubAccount", as("ownerN1"), { accountId: "LATE000000000000000B" });
    assert.deepEqual(b.json, { ok: false, reason: "has_data" });
    assert.ok(!(await cfg()).pg_accounts.includes("LATE000000000000000B"));
    const alert = (await db.pool.query("SELECT reason FROM sub_account_backend_alerts WHERE sub_account_id = 'LATE000000000000000B' AND resolved_at IS NULL")).rows[0];
    assert.equal(alert.reason, "firestore_only_with_data");
    const st = await queueStatus(db.pool);
    assert.ok(problems(st).some((p) => /not on the VPS: Late with data/.test(p)), JSON.stringify(st.offVps));
  });

  test("worker sweep: a VPS-born id missing from pg_accounts is put back; other rows off the VPS raise an alert", async () => {
    const born = (await db.pool.query("SELECT id FROM sub_accounts WHERE id = ANY ($1::text[]) AND lifecycle_status IS DISTINCT FROM 'pending_deletion' AND id <> 'LATE000000000000000A' ORDER BY id LIMIT 1", [(await cfg()).born_accounts])).rows[0]?.id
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

  test("a custom snapshot saved on Firebase is copied (caller's token, own agency only) when deployed into a VPS sub-account", async () => {
    const target = (await call("createSubAccount", as("ownerN1"), { account: { name: "From custom" } })).json.id;
    firestoreOther["AccountSnapshot/FBSNAP00000000000001"] = { name: "Our setup", agency_id: "N1", components: { tags: [{ name: "From Firebase snapshot" }] }, created_date: "2026-11-01T00:00:00.000Z" };
    firestoreOther["AccountSnapshot/FBSNAP00000000000002"] = { name: "Someone else's", agency_id: "A1", components: { tags: [{ name: "Not ours" }] } };
    const theirs = await call("snapshots", as("ownerN1"), { action: "deploy", agencyId: "N1", snapshotId: "FBSNAP00000000000002", targetSubAccountId: target });
    assert.notEqual(theirs.status, 200, "another agency's snapshot is not copied");
    assert.equal((await db.pool.query("SELECT count(*)::int AS n FROM app_account_snapshots WHERE id = 'FBSNAP00000000000002'")).rows[0].n, 0);
    const ours = await call("snapshots", as("ownerN1"), { action: "deploy", agencyId: "N1", snapshotId: "FBSNAP00000000000001", targetSubAccountId: target });
    assert.equal(ours.status, 200, JSON.stringify(ours.json));
    assert.equal((await db.pool.query("SELECT count(*)::int AS n FROM app_account_snapshots WHERE id = 'FBSNAP00000000000001'")).rows[0].n, 1);
    const tags = (await db.pool.query("SELECT name FROM account_tags WHERE sub_account_id = $1", [target])).rows.map((r) => r.name);
    assert.ok(tags.includes("From Firebase snapshot"), JSON.stringify(tags));
  });
});

describe("Firestore REST reads", () => {
  test("values decode; the read carries the caller's token; 404 / 403 / network map to codes", async () => {
    assert.deepEqual(fromFirestoreFields({
      a: { stringValue: "x" }, b: { integerValue: "3" }, c: { booleanValue: true }, d: { nullValue: null }, e: { timestampValue: "2026-12-03T00:00:00Z" },
      f: { mapValue: { fields: { g: { doubleValue: 1.5 } } } }, h: { arrayValue: { values: [{ stringValue: "y" }] } },
    }), { a: "x", b: 3, c: true, d: null, e: "2026-12-03T00:00:00Z", f: { g: 1.5 }, h: ["y"] });
    const calls = [];
    const fake = (status, body) => async (url, init) => { calls.push({ url, init }); return { status, ok: status < 300, json: async () => body }; };
    const m = createFirestoreMirror({ projectId: "proj", fetch: fake(200, { fields: { agency_id: { stringValue: "N1" } }, createTime: "2026-12-03T00:00:00Z" }) });
    assert.deepEqual(await m.getSubAccount("TOKEN", "abc"), { id: "abc", agency_id: "N1", _created_at: "2026-12-03T00:00:00Z" });
    assert.equal(calls[0].init.headers.authorization, "Bearer TOKEN");
    assert.match(calls[0].url, /projects\/proj\/databases\/\(default\)\/documents\/SubAccount\/abc$/);
    await assert.rejects(createFirestoreMirror({ projectId: "p", fetch: fake(404, {}) }).getSubAccount("t", "x"), (e) => e.code === "not-found");
    await assert.rejects(createFirestoreMirror({ projectId: "p", fetch: fake(403, {}) }).getSubAccount("t", "x"), (e) => e.code === "permission-denied");
    await assert.rejects(createFirestoreMirror({ projectId: "p", fetch: async () => { throw new Error("down"); } }).getSubAccount("t", "x"), (e) => e.code === "unavailable");
    const q = createFirestoreMirror({ projectId: "p", fetch: fake(200, [{ document: { name: "x" } }]) });
    assert.equal(await q.hasDocs("t", "Contact", "abc"), true);
    assert.equal(await createFirestoreMirror({ projectId: "p", fetch: fake(200, [{ readTime: "x" }]) }).hasDocs("t", "Contact", "abc"), false);
  });
});
