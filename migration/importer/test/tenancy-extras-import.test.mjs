/** The loader's `tenancyextras` step (Firebase zero, tenancy) on a real PostgreSQL with SYNTHETIC documents. */
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { startPg } from "../../../server/test/helpers/pg.js";
import { runLoad } from "../load.mjs";

const T0 = "2026-10-01T10:00:00.000Z";
const rec = (coll, id, data) => ({ path: `${coll}/${id}`, id, createTime: T0, updateTime: T0, data });
const FIXTURES = {
  SubAccount: [rec("SubAccount", "S1", { name: "Alpha", agency_id: "A1", created_date: T0 })],
  Agency: [rec("Agency", "A1", { name: "Agency One", status: "active" })],
  Users: [rec("Users", "u1", { role: "agency_owner", status: "active", agency_id: "A1", email: "u1@example.test" })],
  TenantLock: [], SystemSettings: [rec("SystemSettings", "platform_config", { maintenanceMode: false, announcements: [{ id: "x", text: "Hello" }] })],
  System: [rec("System", "bootstrap", { uid: "u0", created_at: T0 }), rec("System", "other", { a: 1 })],
  AccessRequest: [rec("AccessRequest", "u2_S1_module_contacts", { requester_uid: "u2", sub_account_id: "S1", agency_id: "A1", status: "pending", recipients: ["u1"], kind: "module", created_at: T0 }),
    rec("AccessRequest", "bad", { status: "pending" })],
  AccountSnapshot: [rec("AccountSnapshot", "snap1", { name: "Our setup", agency_id: "A1", components: { tags: [{ name: "VIP" }] }, created_date: T0 })],
  BrandSettings: [rec("BrandSettings", "S1", { sub_account_id: "S1", colors: ["#123456"] })],
  SaasPlan: [rec("SaasPlan", "p1", { agency_id: "A1", name: "Starter", price_monthly_cents: 4900, created_at: T0 })],
  SaasSubscription: [rec("SaasSubscription", "saas_ss1", { agency_id: "A1", sub_account_id: "S1", saas_plan_id: "p1", status: "active", created_at: T0 })],
  SaasSignup: [rec("SaasSignup", "ss1", { agency_id: "A1", status: "completed", sub_account_id: "S1" })],
  PushDevice: [rec("PushDevice", "d1", { user_id: "u1", token: `t_${"a".repeat(40)}`, label: "Chrome", platform: "desktop", created_at: T0 })],
};

function writeExport(dir, data) {
  fs.mkdirSync(dir, { recursive: true });
  for (const [key, rows] of Object.entries(data)) {
    const body = rows.map((r) => JSON.stringify(r) + "\n").join("");
    fs.writeFileSync(path.join(dir, `${key}.ndjson`), body);
    fs.writeFileSync(path.join(dir, `${key}.checkpoint.json`), JSON.stringify({ key, docs: rows.length, bytes: Buffer.byteLength(body), done: true }));
  }
}

let pg;
let tmp;
let exportDir;
const quiet = { log: () => {} };
before(async () => {
  pg = await startPg({ utf8: true });
  process.env.IMPORTER_TZ_URL = pg.url;
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), "importer-tz-"));
  exportDir = path.join(tmp, "firestore", "2026-12-03T00-00-00");
  writeExport(exportDir, FIXTURES);
});
after(async () => {
  await pg?.stop();
  if (tmp) fs.rmSync(tmp, { recursive: true, force: true });
});

test("dry run validates and writes nothing", async () => {
  const r = await runLoad({ export: exportDir, only: "tenancy,tenancyextras", dryRun: true }, quiet);
  assert.equal(r.collections.AccessRequest.accepted, 1);
  assert.deepEqual(r.collections.AccessRequest.rejected, { "missing required fields": 1 });
  assert.equal((await pg.pool.query("SELECT count(*)::int AS n FROM saas_plans")).rows[0].n, 0);
});

test("tenancy + tenancyextras load every tenancy collection; a re-run changes nothing", async () => {
  const run = () => runLoad({ export: exportDir, databaseUrlEnv: "IMPORTER_TZ_URL", only: "tenancy,tenancyextras" }, quiet);
  const r = await run();
  assert.equal(r.outboxEventsWritten, 0);
  const one = async (sql) => (await pg.pool.query(sql)).rows[0];
  assert.deepEqual((await one("SELECT requester_uid, recipients, status FROM access_requests WHERE id = 'u2_S1_module_contacts'")), { requester_uid: "u2", recipients: ["u1"], status: "pending" });
  assert.equal((await one("SELECT doc->>'name' AS n FROM app_account_snapshots WHERE id = 'snap1'")).n, "Our setup");
  assert.equal((await one("SELECT doc->'colors'->>0 AS c FROM brand_settings WHERE id = 'S1'")).c, "#123456");
  assert.equal((await one("SELECT agency_id, doc->>'name' AS n FROM saas_plans WHERE id = 'p1'")).n, "Starter");
  assert.deepEqual(await one("SELECT sub_account_id, saas_plan_id, status FROM saas_subscriptions WHERE id = 'saas_ss1'"), { sub_account_id: "S1", saas_plan_id: "p1", status: "active" });
  assert.equal((await one("SELECT doc->>'status' AS s FROM saas_signups WHERE id = 'ss1'")).s, "completed");
  assert.equal((await one("SELECT to_regclass('push_devices') AS t")).t, null, "PushDevice (FCM tokens) is not loaded: browsers re-register for Web Push");
  assert.equal((await one("SELECT data->>'uid' AS u FROM platform_settings WHERE id = 'bootstrap'")).u, "u0");
  assert.equal((await one("SELECT data->'announcements'->0->>'text' AS t FROM platform_settings WHERE id = 'platform_config'")).t, "Hello");
  const count = async () => (await one("SELECT (SELECT count(*) FROM access_requests) + (SELECT count(*) FROM saas_plans) AS n")).n;
  const before = await count();
  await run();
  assert.equal(await count(), before);
});
