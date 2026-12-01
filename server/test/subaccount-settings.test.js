/**
 * Sub-account settings written to the VPS first (src/lib/tenancyWrites.js -> PATCH /v1/accounts/:a/settings): Firestore
 * update semantics (dotted map paths, __remove = deleteField), the firestore.rules field checks on the top-level fields
 * that change, the outbox / SSE event of the sub_accounts trigger (999b_sub_account_outbox.sql), own profile and agency
 * settings with the same body shape. Pure parts of src/admin/settingsPatch.js too.
 */
import { test, before, after, describe } from "node:test";
import assert from "node:assert/strict";
import { startPg } from "./helpers/pg.js";
import { seedTenancy } from "./helpers/tenancy.js";
import * as tenancy from "../src/repo/tenancy.js";
import { createTenancyReader, loadAccessWith } from "../src/auth/firebase.js";
import { buildApp } from "../src/app.js";
import { expandPatch, applyExpanded, changedKeys, splitPath, PatchError } from "../src/admin/settingsPatch.js";

describe("settingsPatch (pure)", () => {
  test("dotted paths merge into the stored map; top-level fields replace", () => {
    const current = { name: "A", settings: { a: 1, b: { c: 2 } }, tags: ["x"] };
    const x = expandPatch(current, { name: "B", "settings.b.d": 3, "settings.e": "x" });
    assert.deepEqual(x.top, { name: "B", settings: { a: 1, b: { c: 2, d: 3 }, e: "x" } });
    assert.deepEqual(applyExpanded(current, x), { name: "B", settings: { a: 1, b: { c: 2, d: 3 }, e: "x" }, tags: ["x"] });
    assert.deepEqual(current.settings, { a: 1, b: { c: 2 } }, "the stored document is not mutated");
  });
  test("__remove deletes a field or a key inside a map", () => {
    const current = { website: "w", settings: { a: 1, b: 2 } };
    const x = expandPatch(current, { __remove: ["website", "settings.a", "missing.key"] });
    assert.deepEqual(x, { top: { settings: { b: 2 } }, removed: ["website"] });
    assert.deepEqual(changedKeys(current, x).sort(), ["settings", "website"]);
  });
  test("changedKeys: same value is not a change; timestamps by instant; e-mails case-insensitive", () => {
    const current = { name: "A", created_date: "2026-09-03T10:00:00.000Z", email: "o@x.test", n: null };
    assert.deepEqual(changedKeys(current, expandPatch(current, { name: "A", created_date: "2026-09-03T10:00:00Z", email: "O@X.test" })), []);
    assert.deepEqual(changedKeys(current, expandPatch(current, { name: "B", newField: null })).sort(), ["name", "newField"]);
  });
  test("bad paths are refused", () => {
    assert.throws(() => splitPath("a..b"), PatchError);
    assert.throws(() => splitPath("1a"), PatchError);
    assert.throws(() => expandPatch({}, { "x.y z": 1 }), PatchError);
    assert.throws(() => expandPatch({}, { __remove: "name" }), PatchError);
  });
});

let db;
let app;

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
async function api(method, url, headers, body) {
  const res = await app.inject({ method, url, headers, ...(body !== undefined ? { payload: body } : {}) });
  return { status: res.statusCode, json: res.body ? res.json() : null };
}
const outboxOf = async (accountId) => (await db.pool.query("SELECT topic, entity_type, entity_id, changed, after FROM outbox WHERE sub_account_id = $1 AND entity_type = 'sub_account' ORDER BY id", [accountId])).rows;

before(async () => {
  db = await startPg();
  await seedTenancy(db.pool);
  const config = {
    logger: false, streamSecret: "s", corsOrigins: [], billingMailer: null, paymentsNotify: {}, emailTransport: null,
    files: { dir: "", secret: "" }, adminMailer: null, adminSms: null,
  };
  app = buildApp({ pool: db.pool, identity: identity(db.pool), hub: null, config });
});
after(async () => { await app?.close(); await db?.stop(); });

describe("PATCH /v1/accounts/:a/settings", () => {
  test("business profile + a key inside settings: saved, the rest of settings kept, one outbox event (ids only)", async () => {
    await db.pool.query("DELETE FROM outbox");
    const r = await api("PATCH", "/v1/accounts/S1/settings", as("subAdmin"), {
      timezone: "Asia/Kolkata", website: "https://one.example", "settings.voicemail_message": "Leave a message", updated_at: "2026-12-01T00:00:00.000Z",
    });
    assert.equal(r.status, 200, JSON.stringify(r.json));
    assert.deepEqual(r.json.changed.sort(), ["settings", "timezone", "website"]);
    const s = await tenancy.getSubAccountDoc(db.pool, "S1");
    assert.equal(s.timezone, "Asia/Kolkata");
    assert.equal(s.website, "https://one.example");
    assert.equal(s.settings.voicemail_message, "Leave a message");
    assert.equal(s.settings.auto_missed_call_text_back, true, "other settings keys stay");
    const ev = await outboxOf("S1");
    assert.equal(ev.length, 1);
    assert.equal(ev[0].topic, "sub_account.updated");
    assert.equal(ev[0].entity_id, "S1");
    assert.ok(ev[0].changed.includes("timezone") && ev[0].changed.includes("settings"));
    assert.deepEqual(ev[0].after, { id: "S1" }, "no field values in the event");
  });

  test("saving the same values changes nothing and writes no event", async () => {
    await db.pool.query("DELETE FROM outbox");
    const r = await api("PATCH", "/v1/accounts/S1/settings", as("subAdmin"), { timezone: "Asia/Kolkata" });
    assert.equal(r.status, 200);
    assert.deepEqual(r.json.changed, []);
    assert.equal((await outboxOf("S1")).length, 0);
  });

  test("__remove deletes the field (deleteField)", async () => {
    const r = await api("PATCH", "/v1/accounts/S1/settings", as("subAdmin"), { __remove: ["website"] });
    assert.equal(r.status, 200, JSON.stringify(r.json));
    assert.equal((await tenancy.getSubAccountDoc(db.pool, "S1")).website, undefined);
  });

  test("unchanged server fields in a whole-row edit pass; changed ones are refused (firestore.rules diff)", async () => {
    const s = await tenancy.getSubAccountDoc(db.pool, "S1");
    const same = await api("PATCH", "/v1/accounts/S1/settings", as("agencyOwner"), { name: "Sub One", agency_id: s.agency_id, created_date: s.created_date, city: "Mumbai" });
    assert.equal(same.status, 200, JSON.stringify(same.json));
    const moved = await api("PATCH", "/v1/accounts/S1/settings", as("agencyOwner"), { agency_id: "A2" });
    assert.equal(moved.status, 403);
    const email = await api("PATCH", "/v1/accounts/S1/settings", as("agencyOwner"), { email: "new@example.test" });
    assert.equal(email.status, 403);
  });

  test("call-recording keys cannot change here, also not through a dotted path", async () => {
    const r = await api("PATCH", "/v1/accounts/S1/settings", as("subAdmin"), { "settings.call_recording_mode": "all" });
    assert.equal(r.status, 403);
  });

  test("staff: business profile yes (dotted too), admin-only fields no; viewers nothing", async () => {
    assert.equal((await api("PATCH", "/v1/accounts/S1/settings", as("staffDelete"), { "general_settings.allow_duplicate_contacts": true })).status, 200);
    assert.equal((await api("PATCH", "/v1/accounts/S1/settings", as("staffDelete"), { "settings.voicemail_message": "x" })).status, 403);
    assert.equal((await api("PATCH", "/v1/accounts/S1/settings", as("viewer"), { "general_settings.x": 1 })).status, 403);
  });

  test("bad field paths are a 400", async () => {
    assert.equal((await api("PATCH", "/v1/accounts/S1/settings", as("subAdmin"), { "a..b": 1 })).status, 400);
  });

  test("GET /v1/accounts/:a returns what was saved (the app reads VPS sub-accounts from here)", async () => {
    const r = await api("GET", "/v1/accounts/S1", as("subAdmin"));
    assert.equal(r.status, 200);
    assert.equal(r.json.subAccount.timezone, "Asia/Kolkata");
    assert.equal(r.json.subAccount.city, "Mumbai");
  });
});

describe("own profile and agency settings take the same body", () => {
  test("PATCH /v1/me/profile: dotted notifications merge; privileged fields refused even dotted", async () => {
    await tenancy.upsertUserDoc(db.pool, "staffDelete", { ...(await tenancy.getUserDoc(db.pool, "staffDelete")), notifications: { email: true, push: false } });
    const r = await api("PATCH", "/v1/me/profile", as("staffDelete"), { first_name: "Sam", "notifications.push": true });
    assert.equal(r.status, 200, JSON.stringify(r.json));
    const u = await tenancy.getUserDoc(db.pool, "staffDelete");
    assert.equal(u.first_name, "Sam");
    assert.deepEqual(u.notifications, { email: true, push: true });
    assert.equal((await api("PATCH", "/v1/me/profile", as("staffDelete"), { "permissions.contacts": { enabled: true } })).status, 403);
  });

  test("PATCH /v1/agencies/:id/settings: setDoc-merge paths keep the other sections", async () => {
    await api("PATCH", "/v1/agencies/A1/settings", as("agencyOwner"), { company_settings: { basic: { name: "One" }, address: { city: "Pune" } } });
    const r = await api("PATCH", "/v1/agencies/A1/settings", as("agencyOwner"), { "company_settings.basic.name": "One Ltd", name: "One Ltd" });
    assert.equal(r.status, 200, JSON.stringify(r.json));
    const a = await tenancy.getAgencyDoc(db.pool, "A1");
    assert.deepEqual(a.company_settings, { basic: { name: "One Ltd" }, address: { city: "Pune" } });
    assert.equal(a.name, "One Ltd");
    assert.equal((await api("PATCH", "/v1/agencies/A1/settings", as("agencyOwner"), { referral_code: "X" })).status, 403);
  });
});
