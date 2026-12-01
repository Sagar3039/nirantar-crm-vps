/** reconcile-tenancy.mjs on a real PostgreSQL with SYNTHETIC fixtures: dry run lists differences, --apply copies newer Firestore values. */
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { startPg } from "../../../server/test/helpers/pg.js";
import * as tenancy from "../../../server/src/repo/tenancy.js";

const SCRIPT = fileURLToPath(new URL("../reconcile-tenancy.mjs", import.meta.url));
const T0 = "2026-10-01T10:00:00.000Z";
const rec = (coll, id, data) => ({ path: `${coll}/${id}`, id, createTime: T0, updateTime: T0, data });

let pg;
let tmp;
let exportDir;
before(async () => {
  pg = await startPg();
  // VPS: S1 live on the VPS (time zone edited there), S2 still on Firebase
  await tenancy.upsertAgencyDoc(pg.pool, "A1", { name: "Agency", updated_at: T0 });
  await tenancy.upsertSubAccountDoc(pg.pool, "S1", { name: "Alpha", agency_id: "A1", timezone: "UTC", city: "Pune", updated_at: "2026-11-01T00:00:00.000Z" });
  await tenancy.upsertSubAccountDoc(pg.pool, "S3", { name: "Gamma", agency_id: "A1", website: "w", updated_at: "2026-11-01T00:00:00.000Z" });
  await tenancy.upsertUserDoc(pg.pool, "u1", { email: "u1@x.test", first_name: "Ann", agency_id: "A1", role: "agency_owner", status: "active" });
  await pg.pool.query("UPDATE backend_config SET pg_accounts = ARRAY['S1','S3'] WHERE id = 'default'");
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), "reconcile-tenancy-"));
  exportDir = path.join(tmp, "export");
  fs.mkdirSync(exportDir, { recursive: true });
  const fixtures = {
    SubAccount: [
      rec("SubAccount", "S1", { name: "Alpha", agency_id: "A1", timezone: "Asia/Kolkata", city: "Pune", updated_at: "2026-11-02T00:00:00.000Z" }), // Firestore newer
      rec("SubAccount", "S2", { name: "Beta", agency_id: "A1" }),
      rec("SubAccount", "S3", { name: "Gamma", agency_id: "A1", updated_at: "2026-10-01T00:00:00.000Z" }), // VPS newer
    ],
    Agency: [rec("Agency", "A1", { name: "Agency", updated_at: T0 })],
    Users: [rec("Users", "u1", { email: "U1@x.test", first_name: "Ann", agency_id: "A1", role: "agency_owner", status: "active" })],
  };
  for (const [key, rows] of Object.entries(fixtures)) {
    const body = rows.map((r) => `${JSON.stringify(r)}\n`).join("");
    fs.writeFileSync(path.join(exportDir, `${key}.ndjson`), body);
    fs.writeFileSync(path.join(exportDir, `${key}.checkpoint.json`), JSON.stringify({ key, docs: rows.length, bytes: Buffer.byteLength(body), done: true }));
  }
});
after(async () => {
  await pg?.stop();
  if (tmp) fs.rmSync(tmp, { recursive: true, force: true });
});

const run = (...args) => spawnSync(process.execPath, [SCRIPT, exportDir, ...args], { env: { ...process.env, RECONCILE_DATABASE_URL: pg.url }, encoding: "utf8" });

test("dry run: lists the differing fields of the live VPS sub-accounts only, writes nothing, exit 1", async () => {
  const json = path.join(tmp, "report.json");
  const r = run("--json", json);
  assert.equal(r.status, 1, r.stderr + r.stdout);
  assert.match(r.stdout, /SubAccount\/S1 {2}newer: firestore/);
  assert.match(r.stdout, /timezone\s+firestore="Asia\/Kolkata"\s+vps="UTC"/);
  assert.match(r.stdout, /SubAccount\/S3 {2}newer: vps/);
  assert.doesNotMatch(r.stdout, /S2/, "S2 is not on the VPS");
  assert.match(r.stdout, /Users: 1 compared, 1 identical/, "e-mail case does not count");
  const report = JSON.parse(fs.readFileSync(json, "utf8"));
  assert.equal(report.differing, 2);
  assert.equal((await tenancy.getSubAccountDoc(pg.pool, "S1")).timezone, "UTC");
});

test("--apply copies only the documents whose Firestore copy is newer", async () => {
  const r = run("--apply");
  assert.equal(r.status, 0, r.stderr + r.stdout);
  assert.equal((await tenancy.getSubAccountDoc(pg.pool, "S1")).timezone, "Asia/Kolkata");
  assert.equal((await tenancy.getSubAccountDoc(pg.pool, "S3")).website, "w", "the VPS is newer: kept");
  const again = run();
  assert.equal(again.status, 1, "S3 still differs (VPS newer)");
  assert.doesNotMatch(again.stdout, /SubAccount\/S1/);
});

test("refuses without a database URL", () => {
  const r = spawnSync(process.execPath, [SCRIPT, exportDir], { env: { ...process.env, RECONCILE_DATABASE_URL: "", IMPORT_DATABASE_URL: "" }, encoding: "utf8" });
  assert.equal(r.status, 2);
});
