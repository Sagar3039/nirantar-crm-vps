/**
 * Importer tests on a REAL PostgreSQL (same harness as the server tests: embedded-postgres, or TEST_DATABASE_URL),
 * with SYNTHETIC export fixtures only (no customer data). Run: node --test migration/importer/test/
 */
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { startPg } from "../../../server/test/helpers/pg.js";
import { runLoad } from "../load.mjs";
import { runVerify } from "../verify.mjs";
import { createUrlRewriter, mapContact, newContext } from "../lib/map.mjs";
import { readCollection } from "../lib/ndjson.mjs";
import { getUserDoc, getLocks } from "../../../server/src/repo/tenancy.js";
import { pg as pgLib, migrate } from "../lib/db.mjs";

const PgPool = pgLib.Pool;

const T0 = "2026-10-01T10:00:00.000Z";
const URL_TOKEN = "https://firebasestorage.googleapis.com/v0/b/nirantarcrm.firebasestorage.app/o/accounts%2FS1%2Fmedia%2Froot%2Fpic%201.png?alt=media&token=0b9c1e2a-1111-2222-3333-444455556666";
const FUTURE = new Date(Date.now() + 10 * 86400e3).toISOString();
const PAST = new Date(Date.now() - 86400e3).toISOString();

const rec = (coll, id, data) => ({ path: `${coll}/${id}`, id, createTime: T0, updateTime: T0, data });

function fixtures() {
  return {
    SubAccount: [
      rec("SubAccount", "S1", { name: "Alpha Test", agency_id: "A1", owner_uid: "u1", created_date: T0, logo_url: URL_TOKEN,
        tags_meta: [{ id: "t1", name: "VIP", color: "#ff0000", created_at: T0 }], tags: ["lead", "VIP"] }),
      rec("SubAccount", "S2", { name: "Beta Test", agency_id: "A2", created_date: T0 }),
    ],
    Agency: [rec("Agency", "A1", { name: "Agency One", owner_uid: "u1", status: "active" }), rec("Agency", "A2", { name: "Agency Two" })],
    Users: [rec("Users", "u1", { email: "Owner@Example.test", role: "agency_owner", status: "active", agency_id: "A1", subaccount_access: { S1: { role: "sub_account_admin" } }, signature: "hi" })],
    TenantLock: [rec("TenantLock", "S2__all", { reason: "billing", updated_at: T0 })],
    SystemSettings: [rec("SystemSettings", "platform_config", { maintenanceMode: false, updated_at: T0, updated_by: "u1" })],
    Company: [rec("Company", "C1", { name: "Acme", business_email: "info@acme.test", city: "Pune", sub_account_id: "S1", created_at: T0, updated_at: T0 })],
    Contact: [
      rec("Contact", "k1", { sub_account_id: "S1", first_name: " Asha ", last_name: "Rao", email: "asha@example.test", phone: "+91 98765 43210",
        company: "Acme", company_id: "C1", tags: [" Lead ", "LEAD", "new"], city: "Pune", custom_fields: { cf1: "x" }, linkedin: "in/asha",
        photo: URL_TOKEN, created_date: T0, updated_at: T0, status: "lead", source: "import", import_lists: ["L1"] }),
      rec("Contact", "k2", { sub_account_id: "S1", first_name: "Bina", last_name: "", phone: "9988776655", dnd: { all: true, sms: true }, created_date: T0, tags: [] }),
      rec("Contact", "k3", { sub_account_id: "S2", first_name: "Chetan", email: "chetan@example.test", created_date: T0, tags: ["vip"] }),
      rec("Contact", "k4", { sub_account_id: "GONE", first_name: "Orphan", created_date: T0 }),
      rec("Contact", "k5", { first_name: "NoScope", created_date: T0 }),
      rec("Contact", "k6", { sub_account_id: "S1", first_name: "Dee\u0000pa", company_id: "C9", created_date: "not a date", tags: "a, b" }),
      { path: "Contact/k1/x", id: "x", data: {} },
    ],
    RecycleBin: [
      rec("RecycleBin", "Contact_k7", { record_type: "contact", record_id: "k7", sub_account_id: "S1", deleted_at: T0, expires_at: FUTURE, via: "bulk", bulk_action_id: "B1", deleted_by: { type: "user", id: "u1", name: "Owner" }, data: { sub_account_id: "S1", first_name: "Esha", created_date: T0, tags: ["gone"] } }),
      rec("RecycleBin", "Contact_k8", { record_type: "contact", record_id: "k8", sub_account_id: "S1", deleted_at: T0, expires_at: PAST, data: { sub_account_id: "S1", first_name: "Old" } }),
      rec("RecycleBin", "Contact_k9", { skip: "merged", expires_at: FUTURE }),
      rec("RecycleBin", "Contact_k1", { record_type: "contact", record_id: "k1", sub_account_id: "S1", deleted_at: T0, expires_at: FUTURE, data: { sub_account_id: "S1", first_name: "Stale" } }),
    ],
    Tag: [rec("Tag", "g1", { name: "Partner", sub_account_id: "S1", agency_id: "A1", created_at: T0 })],
    Activity: [
      rec("Activity", "a1", { type: "note", description: "Called, will buy", contact_id: "k1", sub_account_id: "S1", created_date: T0, owner_email: "o@example.test", title: "Note" }),
      rec("Activity", "a2", { type: "sms", sub_account_id: "S1", created_date: T0 }),
      rec("Activity", "a3", { type: "note", contact_id: "nobody", sub_account_id: "S1", created_date: T0 }),
      rec("Activity", "a4", { type: "note", contact_id: "k3", sub_account_id: "S1", created_date: T0 }),
    ],
  };
}

function writeExport(dir, data, { unfinished = [] } = {}) {
  fs.mkdirSync(dir, { recursive: true });
  for (const [key, rows] of Object.entries(data)) {
    const body = rows.map((r) => JSON.stringify(r) + "\n").join("");
    fs.writeFileSync(path.join(dir, `${key}.ndjson`), body);
    const bytes = Buffer.byteLength(body);
    fs.writeFileSync(path.join(dir, `${key}.checkpoint.json`), JSON.stringify({ key, docs: rows.length, bytes, done: !unfinished.includes(key) }));
  }
}

let pg;
let tmp;
let exportDir;
const quiet = { log: () => {} };
const base = () => ({ export: exportDir, databaseUrlEnv: "IMPORTER_TEST_URL", batch: "2" });

before(async () => {
  pg = await startPg();
  process.env.IMPORTER_TEST_URL = pg.url;
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), "importer-test-"));
  exportDir = path.join(tmp, "firestore", "2026-01-01T00-00-00");
  writeExport(exportDir, fixtures());
});
after(async () => {
  await pg?.stop();
  if (tmp) fs.rmSync(tmp, { recursive: true, force: true });
});

test("storage links are rewritten to the files route, whatever the URL shape", () => {
  const u = createUrlRewriter({ base: "/api/v1/files/", known: new Set(["accounts/S1/media/root/pic 1.png"]) });
  assert.equal(u.rewrite(URL_TOKEN), "/api/v1/files/accounts/S1/media/root/pic%201.png");
  assert.equal(u.rewrite(`<img src="${URL_TOKEN}">`), '<img src="/api/v1/files/accounts/S1/media/root/pic%201.png">');
  assert.equal(u.rewrite("https://storage.googleapis.com/nirantarcrm.firebasestorage.app/exports/S1/a.zip?X-Goog-Signature=abc"), "/api/v1/files/exports/S1/a.zip");
  assert.equal(u.rewrite("https://nirantarcrm.firebasestorage.app.storage.googleapis.com/support/x/y.png"), "/api/v1/files/support/x/y.png");
  assert.equal(u.rewrite("gs://nirantarcrm.firebasestorage.app/users/u1/a.jpg"), "/api/v1/files/users/u1/a.jpg");
  assert.equal(u.rewrite("https://example.com/a.png"), "https://example.com/a.png");
  assert.equal(u.stats.links, 5);
  assert.equal(u.stats.missing, 3); // pic 1.png (twice) is in the manifest, the other three are not
});

test("contact mapping keeps unknown fields in extra and folds legacy shapes", () => {
  const ctx = newContext();
  ctx.subAccounts.set("S1", { agency_id: "A1" });
  ctx.companies.set("C1", "S1");
  const f = fixtures().Contact;
  const k1 = mapContact(f[0], ctx).row;
  assert.equal(k1.first_name, "Asha");
  assert.equal(k1.agency_id, "A1");
  assert.equal(k1.company_name, "Acme");
  assert.equal(k1.company_id, "C1");
  assert.deepEqual(k1.tags, ["Lead", "new"]);
  assert.deepEqual(k1.address, { city: "Pune" });
  assert.equal(k1.extra.linkedin, "in/asha");
  assert.match(k1.extra.photo, /^\/api\/v1\/files\/accounts\/S1\//);
  const k2 = mapContact(f[1], ctx);
  assert.equal(k2.row.dnd, true);
  assert.equal(k2.row.dnd_settings.sms, true);
  const k6 = mapContact(f[5], ctx);
  assert.equal(k6.row.first_name, "Deepa");
  assert.equal(k6.row.company_id, null);
  assert.equal(k6.row.extra.company_id, "C9");
  assert.deepEqual(k6.row.tags, ["a", "b"]);
  assert.equal(k6.row.created_at, T0); // invalid created_date -> document create time
  assert.deepEqual(mapContact(f[3], ctx), { reject: "sub-account not in the SubAccount export" });
  assert.deepEqual(mapContact(f[4], ctx), { reject: "missing sub_account_id" });
  assert.deepEqual(mapContact(f[6], ctx), { reject: "path is not Contact/{id}" });
});

test("dry run: counts, rejects with reasons, no database needed", async () => {
  const r = await runLoad({ export: exportDir, dryRun: true }, quiet);
  assert.equal(r.collections.Contact.read, 7);
  assert.equal(r.collections.Contact.accepted, 4);
  assert.deepEqual(r.collections.Contact.rejected, { "sub-account not in the SubAccount export": 1, "missing sub_account_id": 1, "path is not Contact/{id}": 1 });
  assert.equal(r.collections.Contact.extraFields.linkedin, 1);
  assert.equal(r.collections.RecycleBin.accepted, 2); // k7 and the stale k1 entry (which never overrides the live k1)
  assert.equal(r.collections.RecycleBin.skipped["expired (past the 30-day retention)"], 1);
  assert.equal(r.collections.RecycleBin.skipped["merge marker"], 1);
  assert.equal(r.collections.Activity.accepted, 1);
  assert.equal(r.collections.Activity.skipped["no contact_id (not a contact activity)"], 1);
  assert.equal(r.collections.Activity.rejected["contact not loaded (deleted or missing)"], 1);
  assert.equal(r.collections.Activity.rejected["contact belongs to another sub-account"], 1);
  assert.equal(r.collections.Users.accepted, 1);
  assert.ok(r.storageLinks.links >= 2);
});

test("load: every table filled, no outbox events, recycle bin, tags, tenancy", async () => {
  const r = await runLoad(base(), quiet);
  assert.equal(r.outboxEventsWritten, 0);
  assert.equal(r.collections.Contact.inserted, 4);
  const db = pg.pool;
  assert.equal((await db.query("SELECT count(*)::int n FROM outbox")).rows[0].n, 0);
  const live = (await db.query("SELECT id FROM contacts WHERE deleted_at IS NULL ORDER BY id")).rows.map((x) => x.id);
  assert.deepEqual(live, ["k1", "k2", "k3", "k6"]);
  const k1 = (await db.query("SELECT * FROM contacts WHERE id = 'k1'")).rows[0];
  assert.equal(k1.first_name, "Asha"); // the stale Recycle Bin copy did not win
  assert.equal(k1.company_id, "C1");
  assert.deepEqual(k1.tag_keys.sort(), ["lead", "new"]);
  assert.equal(k1.phone_tail, "9876543210");
  const k7 = (await db.query("SELECT * FROM contacts WHERE id = 'k7'")).rows[0];
  assert.ok(k7.deleted_at);
  assert.equal(k7.deleted_via, "bulk");
  assert.equal(k7.delete_action_id, "B1");
  assert.equal(k7.deleted_by, "u1");
  const tags = (await db.query("SELECT sub_account_id, tag_key, name, color FROM account_tags ORDER BY 1, 2")).rows;
  assert.deepEqual(tags.map((t) => `${t.sub_account_id}:${t.name}`), ["S1:a", "S1:b", "S1:gone", "S1:lead", "S1:new", "S1:Partner", "S1:VIP", "S2:vip"]);
  assert.equal(tags.find((t) => t.name === "VIP").color, "#ff0000");
  const acts = (await db.query("SELECT * FROM contact_activities")).rows;
  assert.equal(acts.length, 1);
  assert.equal(acts[0].body, "Called, will buy");
  assert.equal(acts[0].data.title, "Note");
  assert.equal((await db.query("SELECT name FROM companies WHERE id = 'C1'")).rows[0].name, "Acme");
  const u1 = await getUserDoc(db, "u1");
  assert.equal(u1.email, "owner@example.test");
  assert.equal(u1.subaccount_access.S1.role, "sub_account_admin");
  assert.deepEqual(await getLocks(db, "S2"), { users: false, all: true });
  // Firestore updateTime kept per document for the delta pass
  const ver = (await db.query("SELECT collection, count(*)::int n, min(update_time) t FROM import_doc_versions GROUP BY 1 ORDER BY 1")).rows;
  assert.deepEqual(ver.map((v) => `${v.collection}:${v.n}`), ["Activity:1", "Agency:2", "Company:1", "Contact:4", "RecycleBin:2", "SubAccount:2", "SystemSettings:1", "TenantLock:1", "Users:1"]);
  assert.equal(ver[0].t.toISOString(), T0);
  const logo = (await db.query("SELECT logo_url FROM sub_accounts WHERE id = 'S1'")).rows[0].logo_url;
  assert.equal(logo, "/api/v1/files/accounts/S1/media/root/pic%201.png");
});

test("re-running the same export changes nothing; a newer export applies only the differences", async () => {
  const again = await runLoad(base(), quiet);
  assert.equal(again.collections.Contact.inserted, 0);
  assert.equal(again.collections.Contact.updated, 0);
  assert.equal(again.collections.Contact.unchanged, 4);
  assert.equal(again.collections.Activity.inserted + again.collections.Activity.updated, 0);
  const v1 = (await pg.pool.query("SELECT version FROM contacts WHERE id = 'k2'")).rows[0].version;
  const f = fixtures();
  f.Contact[1].data.first_name = "Binaa";
  f.TenantLock = []; // lock lifted in Firebase
  writeExport(exportDir, f);
  const r = await runLoad(base(), quiet);
  assert.equal(r.collections.Contact.updated, 1);
  assert.equal(r.collections.Contact.inserted, 0);
  const k2 = (await pg.pool.query("SELECT first_name, version FROM contacts WHERE id = 'k2'")).rows[0];
  assert.equal(k2.first_name, "Binaa");
  assert.equal(k2.version, v1 + 1);
  assert.deepEqual(await getLocks(pg.pool, "S2"), { users: false, all: false });
  writeExport(exportDir, fixtures());
  await runLoad(base(), quiet);
});

test("verify: counts, sample and search match; a changed row is reported", async () => {
  const ok = await runVerify({ ...base(), sample: "10" }, quiet);
  assert.deepEqual(ok.problems, []);
  assert.equal(ok.sample.size, 4);
  assert.equal(ok.sample.identical, 4);
  assert.equal(ok.search.email.found, ok.search.email.tried);
  assert.equal(ok.search.phone.found, ok.search.phone.tried);
  await pg.pool.query("UPDATE contacts SET last_name = 'Changed' WHERE id = 'k1'");
  await pg.pool.query("DELETE FROM contacts WHERE id = 'k3'");
  const bad = await runVerify({ ...base(), sample: "10" }, quiet);
  assert.ok(bad.problems.some((p) => /counts differ/.test(p)));
  assert.ok(bad.sample.columnMismatches.last_name >= 1);
  assert.ok(bad.problems.some((p) => /missing in PostgreSQL/.test(p)));
  await runLoad(base(), quiet); // repairs
  const fixed = await runVerify({ ...base(), sample: "10" }, quiet);
  assert.deepEqual(fixed.problems, []);
});

test("--sub-account loads one sub-account only; --prune removes rows gone from the export", async () => {
  // a second database on the same server (one embedded cluster per process)
  const name = `imp2_${Date.now()}`;
  await pg.pool.query(`CREATE DATABASE ${name}`);
  const u = new URL(pg.url);
  u.pathname = `/${name}`;
  const pool2 = new PgPool({ connectionString: u.toString(), max: 2 });
  await migrate(pool2);
  const pg2 = { pool: pool2, stop: async () => { await pool2.end(); await pg.pool.query(`DROP DATABASE ${name} WITH (FORCE)`); } };
  process.env.IMPORTER_TEST_URL2 = u.toString();
  try {
    const r = await runLoad({ ...base(), databaseUrlEnv: "IMPORTER_TEST_URL2", subAccount: "S2" }, quiet);
    assert.equal(r.collections.Contact.accepted, 1);
    assert.equal(r.collections.Contact.skipped["other sub-account"], 4);
    assert.deepEqual((await pg2.pool.query("SELECT DISTINCT sub_account_id s FROM contacts")).rows.map((x) => x.s), ["S2"]);
    assert.deepEqual((await pg2.pool.query("SELECT sub_account_id || ':' || name t FROM account_tags")).rows.map((x) => x.t), ["S2:vip"]);
    await pg2.pool.query("INSERT INTO contacts (id, sub_account_id, first_name) VALUES ('zz', 'S2', 'Not in export'), ('yy', 'S1', 'Other account')");
    const p = await runLoad({ ...base(), databaseUrlEnv: "IMPORTER_TEST_URL2", subAccount: "S2", prune: true, only: "contacts" }, quiet);
    assert.equal(p.pruned.contacts, 1);
    assert.deepEqual((await pg2.pool.query("SELECT id FROM contacts ORDER BY id")).rows.map((x) => x.id), ["k3", "yy"]);
  } finally {
    await pg2.stop();
  }
});

test("safety: wrong target database and unfinished collections are refused", async () => {
  await assert.rejects(runLoad({ ...base(), expectDb: "nirantar_staging" }, quiet), /expected "nirantar_staging"/);
  const dir2 = path.join(tmp, "firestore", "partial");
  const f = fixtures();
  writeExport(dir2, f, { unfinished: ["Contact", "Activity"] });
  // unfinished collections are not loaded (reported), unless --allow-partial reads their checkpointed part
  const r = await runLoad({ export: dir2, dryRun: true }, quiet);
  assert.deepEqual(r.notFinished.sort(), ["Activity", "Contact"]);
  assert.equal(r.collections.Contact, undefined);
  const ck = JSON.parse(fs.readFileSync(path.join(dir2, "Contact.checkpoint.json"), "utf8"));
  fs.appendFileSync(path.join(dir2, "Contact.ndjson"), '{"path":"Contact/half","id":"ha'); // a page being written
  let n = 0;
  for await (const x of readCollection(dir2, "Contact", { allowPartial: true })) { assert.ok(!x._bad); n++; }
  assert.equal(n, ck.docs);
});
