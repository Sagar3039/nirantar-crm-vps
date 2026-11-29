/** The loader's `admin` step on a real PostgreSQL with SYNTHETIC documents (no customer data). */
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createRequire } from "node:module";
import { startPg } from "../../../server/test/helpers/pg.js";
import { runLoad } from "../load.mjs";

const require = createRequire(import.meta.url);
const R = require("../../../server/src/admin/vendor/reportRollup.cjs");

const T0 = "2026-10-01T10:00:00.000Z";
const rec = (coll, id, data) => ({ path: `${coll}/${id}`, id, createTime: T0, updateTime: T0, data });

function fixtures() {
  const contacts = Array.from({ length: 12 }, (_, i) => rec("Contact", `c${i}`, {
    sub_account_id: "S1", agency_id: "A1", first_name: `C${i}`, status: ["lead", "customer", "prospect"][i % 3], source: i % 2 ? "Facebook" : "Google",
    created_date: new Date(Date.UTC(2026, 9, 1 + i, 5 + i, 15)).toISOString(), ...(i === 3 ? { first_touch: { source: "ads", campaign: "Diwali" } } : {}),
  }));
  // What Firebase's roll-ups hold for these contacts (the same vendored contribution code).
  const docs = R.aggregate({ contacts: contacts.map((c) => c.data) });
  const rollups = [...docs.values()].map((d) => rec("ReportRollup", R.docIdFor("S1", d.grain, d.key), d));
  return {
    SubAccount: [rec("SubAccount", "S1", { name: "Alpha", agency_id: "A1", created_date: T0 })],
    Agency: [rec("Agency", "A1", { name: "Agency One", status: "active" })],
    Users: [rec("Users", "u1", { role: "agency_owner", status: "active", agency_id: "A1", email: "u1@example.test" })], TenantLock: [], SystemSettings: [rec("SystemSettings", "platform_config", { maintenanceMode: false })],
    Contact: contacts,
    AuditLog: [
      rec("AuditLog", "a1", { agency_id: "A1", sub_account_id: "S1", module: "contacts", action: "contact.created", action_label: "Contact Created", document_id: "c1", document_name: "C1",
        actor: { type: "user", id: "u1", name: "U One", email: "u1@example.test", source: "web", label: "Web User" }, actor_key: "user:u1", summary: "Created contact C1",
        changes: [{ field: "first_name", label: "First Name", before: null, after: "C1" }], created_at: T0, expires_at: { _seconds: 1900000000, _nanoseconds: 0 } }),
      rec("AuditLog", "legacy", { agency_id: "A1", action: "team.invite", target_id: "u9", actor_uid: "u1", actor_email: "u1@example.test", summary: "Invited", created_at: "2026-01-01T00:00:00.000Z" }),
      rec("AuditLog", "nodate", { agency_id: "A1", action: "x.y" }),
    ],
    Notification: [rec("Notification", "n1", { user_id: "u1", sub_account_id: "S1", sub_account_name: "Alpha", type: "new_lead", title: "New lead", body: "Hi", link: "/account/S1/contacts", read: false, created_at: T0, extra_field: 1 })],
    SubAccountInvitations: [rec("SubAccountInvitations", "i1", { token: "inv_abc", sub_account_id: "S1", agency_id: "A1", role: "staff", permissions: { contacts: { enabled: true } }, max_uses: 1, used_count: 0, status: "active", sub_account_name: "Alpha", created_at: T0 })],
    CustomValue: [rec("CustomValue", "cv1", { sub_account_id: "S1", name: "Office", key: "office", value: "Pune" }), rec("CustomValue", "cv2", { sub_account_id: "GONE", name: "X" })],
    ReportRollup: rollups,
  };
}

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
  process.env.IMPORTER_ADMIN_URL = pg.url;
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), "importer-admin-"));
  exportDir = path.join(tmp, "firestore", "2026-11-29T00-00-00");
  writeExport(exportDir, fixtures());
});
after(async () => {
  await pg?.stop();
  if (tmp) fs.rmSync(tmp, { recursive: true, force: true });
});

test("admin step: audit entries (old and new shapes), the bell, invitations, custom values; roll-ups recomputed match Firebase's", async () => {
  const r = await runLoad({ export: exportDir, databaseUrlEnv: "IMPORTER_ADMIN_URL", only: "tenancy,contacts,admin" }, quiet);
  assert.equal(r.collections.AuditLog.accepted, 2);
  assert.deepEqual(r.collections.AuditLog.rejected, { "no created_at": 1 });
  assert.deepEqual(r.collections.CustomValue.rejected, { "sub-account not in the SubAccount export": 1 });
  assert.equal(r.outboxEventsWritten, 0);
  const a = (await pg.pool.query("SELECT * FROM audit_entries WHERE id = 'a1'")).rows[0];
  assert.equal(a.actor_key, "user:u1");
  assert.equal(a.changes[0].after, "C1");
  assert.equal(new Date(a.expires_at).getTime(), 1900000000 * 1000);
  const legacy = (await pg.pool.query("SELECT module, actor_key, document_id FROM audit_entries WHERE id = 'legacy'")).rows[0];
  assert.deepEqual(legacy, { module: "settings", actor_key: "user:u1", document_id: "u9" });
  assert.equal((await pg.pool.query("SELECT data->>'extra_field' AS x FROM staff_notifications WHERE id = 'n1'")).rows[0].x, "1");
  assert.equal((await pg.pool.query("SELECT token FROM sub_account_invitations WHERE id = 'i1'")).rows[0].token, "inv_abc");
  assert.equal((await pg.pool.query("SELECT value FROM custom_values WHERE id = 'cv1'")).rows[0].value, "Pune");
  assert.equal(r.reportsParity.subAccounts, 1);
  assert.equal(r.reportsParity.same, 1, JSON.stringify(r.reportsParity.different));
  assert.equal(r.reportsParity.rebuilt.S1.contacts, 12);
  // Re-run: same rows.
  const before = (await pg.pool.query("SELECT count(*)::int AS n FROM audit_entries")).rows[0].n;
  await runLoad({ export: exportDir, databaseUrlEnv: "IMPORTER_ADMIN_URL", only: "admin" }, quiet);
  assert.equal((await pg.pool.query("SELECT count(*)::int AS n FROM audit_entries")).rows[0].n, before);
});
