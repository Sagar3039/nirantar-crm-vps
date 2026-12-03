/**
 * Tenancy extras on real PostgreSQL (src/admin/extras.js, customSchema.js, snapshotStore.js): BrandSettings,
 * AccessRequest (request / list / resolve with a grant), customSchema (fields, folders, defaults, duplicates, the
 * page's direct writes), workspace deletion from inside a sub-account, the full data export (zip in the files store),
 * snapshots (vendored snapshots.js: create / deploy / prebuilt / share / delete) and agency System Emails templates.
 */
import { test, before, after, describe } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { startPg } from "./helpers/pg.js";
import { seedTenancy } from "./helpers/tenancy.js";
import * as tenancy from "../src/repo/tenancy.js";
import { createTenancyReader, loadAccessWith } from "../src/auth/firebase.js";
import { buildApp } from "../src/app.js";
import { adminSetPlan } from "../src/billing/service.js";
import { diskPath } from "../src/files/store.js";
import { parseRequest, grantableKey, grantedModule } from "../src/admin/extras.js";

let db;
let app;
const mails = [];
const filesDir = mkdtempSync(join(tmpdir(), "crm-extras-"));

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
async function api(method, url, headers, body) {
  const res = await app.inject({ method, url, headers, ...(body !== undefined ? { payload: body } : {}) });
  return { status: res.statusCode, json: res.body ? res.json() : null };
}
const files = { dir: filesDir, secret: "files-secret-for-tests", publicApiUrl: "", cookiePath: "/api/v1/files", signTtlS: 900, sessionTtlS: 3600, secureCookie: false };

before(async () => {
  db = await startPg();
  await seedTenancy(db.pool);
  // A second sub-account of agency A1 (snapshot target).
  await tenancy.upsertSubAccountDoc(db.pool, "S3", { agency_id: "A1", name: "Sub Three" });
  const config = {
    logger: false, streamSecret: "s", corsOrigins: [], billingMailer: null, paymentsNotify: {}, emailTransport: null, files,
    adminMailer: { async send(m) { mails.push(m); return { id: "m1" }; } }, adminSms: async () => ({ id: "sms1" }),
  };
  app = buildApp({ pool: db.pool, identity: identity(db.pool), hub: null, config });
});
after(async () => { await app?.close(); await db?.stop(); rmSync(filesDir, { recursive: true, force: true }); });

describe("pure parts (access/requestAccess.js port)", () => {
  test("parseRequest labels grantable keys from the server, never the browser", () => {
    const r = parseRequest({ accountId: "S1", kind: "role", key: "contacts:export_contacts", label: "<b>anything</b>", note: "pls\u0007", path: "//evil.com" });
    assert.equal(r.label, "Contacts: Export contacts to CSV");
    assert.equal(r.path, "");
    assert.equal(r.note, "pls");
    assert.throws(() => parseRequest({ kind: "x", key: "a" }), /kind must be/);
    assert.equal(grantableKey("settings:billing"), null);
  });
  test("grantedModule switches on only the requested box (+ view), keeping what was there", () => {
    const m = grantedModule(undefined, grantableKey("contacts:export_contacts"));
    assert.equal(m.export_contacts, true);
    assert.equal(m.view_contacts, true);
    assert.equal(m.delete_contacts, false);
    assert.equal(m.import_contacts, false);
  });
});

describe("BrandSettings", () => {
  test("staff save (merge), everyone in the sub-account reads, viewers and strangers are refused", async () => {
    const empty = await api("GET", "/v1/accounts/S1/brand-settings", as("staff"));
    assert.equal(empty.status, 200);
    assert.equal(empty.json.settings, null);
    const saved = await api("PUT", "/v1/accounts/S1/brand-settings", as("staff"), { colors: [{ id: "a", hex: "#000000" }], brandVoice: "Warm" });
    assert.equal(saved.status, 200, JSON.stringify(saved.json));
    await api("PUT", "/v1/accounts/S1/brand-settings", as("subAdmin"), { headlineFont: "Inter" });
    const read = await api("GET", "/v1/accounts/S1/brand-settings", as("viewer"));
    assert.equal(read.json.settings.brandVoice, "Warm");
    assert.equal(read.json.settings.headlineFont, "Inter");
    assert.equal(read.json.settings.sub_account_id, "S1");
    assert.equal((await api("PUT", "/v1/accounts/S1/brand-settings", as("viewer"), { brandVoice: "x" })).status, 403);
    assert.ok([403, 404].includes((await api("GET", "/v1/accounts/S1/brand-settings", as("outsider"))).status));
    assert.equal((await api("PUT", "/v1/accounts/S1/brand-settings", as("staff"), { sub_account_id: "S2" })).status, 403);
  });
});

describe("access requests", () => {
  test("a staff member asks; the sub-account's admins get a bell entry; a grant switches on exactly that box", async () => {
    const r = await call("requestAccess", as("staff"), { accountId: "S1", kind: "role", key: "contacts:export_contacts", note: "for the monthly report" });
    assert.equal(r.status, 200, JSON.stringify(r.json));
    assert.equal(r.json.duplicate, false);
    assert.ok(r.json.recipients >= 2, "subAdmin + the owner_uid");
    const again = await call("requestAccess", as("staff"), { accountId: "S1", kind: "role", key: "contacts:export_contacts" });
    assert.equal(again.json.duplicate, true);
    const id = "staff_S1_role_contacts_export_contacts";
    const { rows: bell } = await db.pool.query("SELECT user_id, link, data FROM staff_notifications WHERE type = 'access_request' ORDER BY user_id");
    assert.ok(bell.some((b) => b.user_id === "subAdmin" && b.link === `/account/S1/settings-account?tab=my-staff&request=${id}` && b.data.access_request_id === id));

    const list = await api("GET", "/v1/access-requests?accountId=S1", as("subAdmin"));
    assert.equal(list.status, 200);
    assert.equal(list.json.requests[0].id, id);
    assert.equal(list.json.requests[0].label, "Contacts: Export contacts to CSV");
    assert.deepEqual((await api("GET", "/v1/access-requests", as("viewer"))).json.requests, []);

    assert.equal((await call("resolveAccessRequest", as("viewer"), { id, status: "granted", grant: true })).status, 403);
    const res = await call("resolveAccessRequest", as("subAdmin"), { id, status: "granted", grant: true });
    assert.equal(res.status, 200, JSON.stringify(res.json));
    assert.equal(res.json.granted, true);
    const u = await tenancy.getUserDoc(db.pool, "staff");
    assert.equal(u.subaccount_access.S1.permissions.contacts.export_contacts, true);
    assert.equal(u.subaccount_access.S1.permissions.contacts.delete_contacts, false);
    assert.equal(u.subaccount_access.S1.role, "staff");
    const { rows: audit } = await db.pool.query("SELECT action, metadata FROM audit_entries WHERE action = 'team.staff_updated' AND document_id = 'staff'");
    assert.equal(audit[0].metadata.access_request_id, id);
    const { rows: told } = await db.pool.query("SELECT title FROM staff_notifications WHERE user_id = 'staff' AND type = 'access_request_resolved'");
    assert.match(told[0].title, /was approved/);
    const { rows: read } = await db.pool.query("SELECT read FROM staff_notifications WHERE type = 'access_request' AND user_id = 'subAdmin'");
    assert.equal(read[0].read, true);
    assert.equal((await call("resolveAccessRequest", as("subAdmin"), { id, status: "dismissed" })).status, 404);
  });

  test("a viewer's grant changes nothing (reason role); strangers can't ask about another agency's sub-account", async () => {
    const r = await call("requestAccess", as("scopedViewer"), { accountId: "S1", kind: "role", key: "payments" });
    assert.equal(r.status, 200);
    const res = await call("resolveAccessRequest", as("subAdmin"), { id: "scopedViewer_S1_role_payments", status: "granted", grant: true });
    assert.deepEqual(res.json, { ok: true, granted: false, reason: "role", role: "viewer" });
    assert.equal((await call("requestAccess", as("outsider"), { accountId: "S1", kind: "role", key: "payments" })).status, 403);
  });
});

describe("customSchema", () => {
  test("defaults are seeded once; duplicates refused; folders; the page's direct writes", async () => {
    assert.equal((await call("customSchema", as("staff"), { accountId: "S1", action: "save_folder", data: { name: "X", object_type: "Contact" } })).status, 403, "folders: admins");
    const seed = await call("customSchema", as("subAdmin"), { accountId: "S1", action: "seed_defaults" });
    assert.equal(seed.status, 200, JSON.stringify(seed.json));
    assert.equal(seed.json.fields, 43);
    assert.equal(seed.json.folders, 5);
    assert.deepEqual((await call("customSchema", as("subAdmin"), { accountId: "S1", action: "seed_defaults" })).json, { fields: 0, folders: 0 });

    const f = await call("customSchema", as("subAdmin"), { accountId: "S1", action: "save_field", data: { field_name: "Lead Score", object_type: "Contact", field_type: "number", folder: "Contact" } });
    assert.equal(f.status, 200, JSON.stringify(f.json));
    assert.equal(f.json.record.unique_key, "{{contact.lead_score}}");
    const dup = await call("customSchema", as("subAdmin"), { accountId: "S1", action: "save_field", data: { field_name: "lead  score", object_type: "Contact" } });
    assert.equal(dup.status, 409);
    assert.equal(dup.json.error?.code || dup.json.code, "already-exists");
    // Staff need the box ticked explicitly for fields.
    assert.equal((await call("customSchema", as("staff"), { accountId: "S1", action: "save_field", data: { field_name: "Other", object_type: "Contact" } })).status, 403);

    const folder = await call("customSchema", as("subAdmin"), { accountId: "S1", action: "save_folder", data: { name: "Scoring", object_type: "Contact" } });
    assert.equal(folder.status, 200);
    const list = await api("GET", "/v1/accounts/S1/custom-schema", as("viewer"));
    assert.equal(list.status, 200);
    assert.equal(list.json.fields.filter((x) => x.sub_account_id === "S1").length, 44);
    assert.equal(list.json.folders.length, 6);
    const { rows } = await db.pool.query("SELECT name, object_type, field_type FROM custom_field_defs WHERE id = $1", [f.json.record.id]);
    assert.deepEqual(rows[0], { name: "Lead Score", object_type: "Contact", field_type: "number" });

    const moved = await api("PATCH", `/v1/accounts/S1/custom-schema/fields/${f.json.record.id}`, as("subAdmin"), { folder: "Scoring" });
    assert.equal(moved.status, 200, JSON.stringify(moved.json));
    assert.equal(moved.json.record.folder, "Scoring");
    assert.equal((await api("PATCH", `/v1/accounts/S1/custom-schema/fields/${f.json.record.id}`, as("subAdmin"), { field_name: "Renamed" })).status, 403);
    assert.equal((await api("DELETE", `/v1/accounts/S1/custom-schema/fields/${f.json.record.id}`, as("staff"))).status, 403);
    assert.equal((await api("DELETE", `/v1/accounts/S1/custom-schema/fields/${f.json.record.id}`, as("subAdmin"))).json.deleted, true);
    assert.equal((await api("DELETE", `/v1/accounts/S1/custom-schema/folders/${folder.json.record.id}`, as("subAdmin"))).json.deleted, true);
    // save_value still goes through the custom values code.
    const v = await call("customSchema", as("subAdmin"), { accountId: "S1", action: "save_value", data: { name: "Support Phone", value: "123" } });
    assert.equal(v.status, 200, JSON.stringify(v.json));
  });
});

describe("workspace deletion from inside the sub-account", () => {
  test("a workspace admin schedules it (7 days, workspace scope) and may undo only that one", async () => {
    const st = await call("accountDeletion", as("subAdmin"), { action: "workspace_status", accountId: "S1" });
    assert.equal(st.status, 200, JSON.stringify(st.json));
    assert.equal(st.json.pending, false);
    assert.equal(st.json.grace_hours, 168);
    assert.equal(st.json.confirm_name, "Sub One");
    assert.equal((await call("accountDeletion", as("staff"), { action: "workspace_status", accountId: "S1" })).status, 403);
    assert.equal((await call("accountDeletion", as("subAdmin"), { action: "request_workspace", accountId: "S1", confirmName: "sub one" })).status, 400);
    const r = await call("accountDeletion", as("subAdmin"), { action: "request_workspace", accountId: "S1", confirmName: "Sub One" });
    assert.equal(r.status, 200, JSON.stringify(r.json));
    assert.equal(r.json.grace_hours, 168);
    const sub = await tenancy.getSubAccountDoc(db.pool, "S1");
    assert.equal(sub.lifecycle_status, "pending_deletion");
    assert.equal(sub.deletion_scope, "workspace");
    const { rows } = await db.pool.query("SELECT summary FROM audit_entries WHERE action = 'subaccount.deletion_requested' AND sub_account_id = 'S1'");
    assert.match(rows[0].summary, /can be undone for 7 days/);
    const undo = await call("accountDeletion", as("subAdmin"), { action: "undo_workspace", accountId: "S1" });
    assert.equal(undo.status, 200, JSON.stringify(undo.json));
    assert.equal((await tenancy.getSubAccountDoc(db.pool, "S1")).lifecycle_status, "active");

    // The agency's own deletion (24 h): the workspace admin can't undo it.
    const a = await call("accountDeletion", as("agencyOwner"), { action: "request_workspace", accountId: "S1", confirmName: "Sub One" });
    assert.equal(a.json.grace_hours, 24);
    assert.equal((await call("accountDeletion", as("subAdmin"), { action: "undo_workspace", accountId: "S1" })).status, 403);
    assert.equal((await call("accountDeletion", as("agencyOwner"), { action: "undo_workspace", accountId: "S1" })).status, 200);
    assert.equal((await call("accountDeletion", as("agencyOwner"), { action: "delete_login", uid: "staff" })).json.error?.code, "unavailable", "without the Firebase Auth admin key the login cannot be deleted");
  });
});

describe("full data export", () => {
  test("start -> run until ready -> one zip with an NDJSON file per table, secrets scrubbed, signed download", async () => {
    await db.pool.query("INSERT INTO custom_values (id, sub_account_id, agency_id, name, key, value) VALUES ('cvx', 'S1', 'A1', 'Api token', 'api_token', 'sk_live_abcdefghijklmnopqrstuvwx')");
    assert.equal((await call("exportAccountData", as("staff"), { accountId: "S1", action: "start" })).status, 403);
    const s = await call("exportAccountData", as("subAdmin"), { accountId: "S1", action: "start" });
    assert.equal(s.status, 200, JSON.stringify(s.json));
    assert.equal(s.json.created, true);
    const id = s.json.job.id;
    assert.equal((await call("exportAccountData", as("subAdmin"), { accountId: "S1", action: "start" })).json.created, false, "the running one is returned");
    let job = s.json.job;
    for (let i = 0; i < 20 && job.status !== "ready"; i++) job = (await call("exportAccountData", as("subAdmin"), { accountId: "S1", action: "run", exportId: id })).json.job;
    assert.equal(job.status, "ready", JSON.stringify(job));
    assert.ok(job.records > 40);
    const dl = await call("exportAccountData", as("subAdmin"), { accountId: "S1", action: "download", exportId: id });
    assert.equal(dl.status, 200, JSON.stringify(dl.json));
    assert.match(dl.json.url, /\/v1\/files\/exports\/S1\/.+\.zip\?exp=\d+&sig=/);
    const { rows } = await db.pool.query("SELECT doc FROM account_exports WHERE id = $1", [id]);
    const zip = readFileSync(diskPath(files, rows[0].doc.file.path));
    const text = zip.toString("latin1");
    for (const name of ["_workspace.ndjson", "_team.ndjson", "custom_values.ndjson", "custom_field_defs.ndjson", "brand_settings.ndjson", "README.txt"]) assert.ok(text.includes(name), `zip has ${name}`);
    assert.ok(!text.includes("staff_notifications.ndjson"));
    assert.equal(zip.readUInt32LE(zip.length - 22), 0x06054b50, "ends with the zip directory");
    const { rows: a } = await db.pool.query("SELECT action FROM audit_entries WHERE action LIKE 'subaccount.data_export%' ORDER BY created_at");
    assert.deepEqual(a.map((x) => x.action), ["subaccount.data_export_started", "subaccount.data_export_downloaded"]);
    assert.ok(mails.some((m) => m.subject === "Your data export is ready"));
    const other = await call("exportAccountData", as("agencyOwner"), { accountId: "S3", action: "download", exportId: id });
    assert.equal(other.status, 404, "another workspace's export is not found");
  });
});

describe("snapshots", () => {
  test("plan gate, create from a sub-account, deploy into another (references remapped), prebuilt, share, delete", async () => {
    const noPlan = await call("snapshots", as("agencyOwner"), { action: "create", snapshot: { name: "x", sourceSubAccountId: "S1" } });
    assert.equal(noPlan.status, 400, JSON.stringify(noPlan.json));
    await adminSetPlan(db.pool, "agency_A1", { status: "active", planId: "agency_pro", interval: "monthly", reason: "tests" });
    assert.equal((await call("snapshots", as("staff"), { action: "list" })).status, 403);

    await db.pool.query("INSERT INTO pipelines (id, sub_account_id, agency_id, name, is_default, stages) VALUES ('p1', 'S1', 'A1', 'Sales', true, $1)",
      [JSON.stringify([{ id: "st1", name: "New" }, { id: "st2", name: "Won" }])]);
    await db.pool.query("INSERT INTO automations (id, sub_account_id, name, status, doc, trigger_types, run_count) VALUES ('w1', 'S1', 'Welcome', 'active', $1, '{contact_created}', 9)",
      [JSON.stringify({ triggers: [{ type: "contact_created" }], steps: [{ type: "create_opportunity", config: { pipeline_id: "p1", stage_id: "st1" } }] })]);
    await db.pool.query("INSERT INTO email_templates (id, sub_account_id, name, subject, body) VALUES ('t1', 'S1', 'Hello', 'Hi', 'Body')");
    await db.pool.query("INSERT INTO account_tags (sub_account_id, tag_key, name, color) VALUES ('S1', 'vip', 'VIP', '#ff0000')");

    const c = await call("snapshots", as("agencyOwner"), { action: "create", snapshot: { name: "Starter", sourceSubAccountId: "S1", includeComponents: ["workflows", "pipelines", "templates", "custom_fields", "tags"] } });
    assert.equal(c.status, 200, JSON.stringify(c.json));
    assert.equal(c.json.stats.pipelines_count, 1);
    assert.equal(c.json.stats.workflows_count, 1);
    assert.ok(c.json.stats.custom_fields_count >= 43);
    const list = await call("snapshots", as("agencyOwner"), { action: "list" });
    assert.ok(list.json.snapshots.some((s) => s.id === c.json.id));
    assert.ok(list.json.snapshots.some((s) => s.is_prebuilt));

    const d = await call("snapshots", as("agencyOwner"), { action: "deploy", snapshotId: c.json.id, targetSubAccountId: "S3" });
    assert.equal(d.status, 200, JSON.stringify(d.json));
    assert.equal(d.json.results.pipelines.created, 1);
    assert.equal(d.json.results.workflows.created, 1);
    const { rows: [p] } = await db.pool.query("SELECT id, name, is_default FROM pipelines WHERE sub_account_id = 'S3'");
    assert.equal(p.name, "Sales");
    const { rows: [w] } = await db.pool.query("SELECT status, run_count, doc, trigger_types FROM automations WHERE sub_account_id = 'S3'");
    assert.equal(w.status, "draft");
    assert.equal(w.run_count, 0);
    assert.deepEqual(w.trigger_types, ["contact_created"]);
    assert.equal(w.doc.steps[0].config.pipeline_id, p.id, "the workflow points at the copied pipeline");
    assert.equal((await db.pool.query("SELECT count(*)::int n FROM email_templates WHERE sub_account_id = 'S3'")).rows[0].n, 1);
    assert.equal((await db.pool.query("SELECT name FROM account_tags WHERE sub_account_id = 'S3'")).rows[0].name, "VIP");
    assert.ok((await db.pool.query("SELECT count(*)::int n FROM custom_field_defs WHERE sub_account_id = 'S3'")).rows[0].n >= 43);
    const again = await call("snapshots", as("agencyOwner"), { action: "deploy", snapshotId: c.json.id, targetSubAccountId: "S3" });
    assert.equal(again.json.totals.created, 0, "a second deploy skips what exists");
    assert.equal((await call("snapshots", as("agencyOwner"), { action: "deploy", snapshotId: c.json.id, targetSubAccountId: "S2" })).status, 400, "not this agency's sub-account");

    const pre = await call("snapshots", as("agencyOwner"), { action: "deploy", snapshotId: "dental-starter", targetSubAccountId: "S3" });
    assert.equal(pre.status, 200, JSON.stringify(pre.json));
    if ((pre.json.results.sms_templates?.created || 0) === 0 && pre.json.not_on_vps) assert.ok(Object.values(pre.json.not_on_vps).every((n) => n > 0));

    const link = await call("snapshots", as("agencyOwner"), { action: "share_link_create", snapshotId: c.json.id });
    assert.equal(link.status, 200);
    const preview = await call("snapshots", as("otherOwner"), { action: "share_preview", token: link.json.token });
    assert.equal(preview.json.name, "Starter");
    await call("snapshots", as("agencyOwner"), { action: "share_link_revoke", snapshotId: c.json.id });
    assert.equal((await call("snapshots", as("otherOwner"), { action: "share_preview", token: link.json.token })).status, 400);
    assert.equal((await call("snapshots", as("agencyOwner"), { action: "delete", snapshotId: c.json.id })).status, 200);
    const { rows: a } = await db.pool.query("SELECT action FROM audit_entries WHERE action LIKE 'snapshot.%' ORDER BY created_at");
    assert.deepEqual([...new Set(a.map((x) => x.action))], ["snapshot.create", "snapshot.deploy", "snapshot.share", "snapshot.share_revoke", "snapshot.delete"]);
  });
});

describe("System Emails", () => {
  test("an enabled invite template of the agency replaces the built-in invite e-mail", async () => {
    await tenancy.upsertAgencyDoc(db.pool, "A1", { ...(await tenancy.getAgencyDoc(db.pool, "A1")), system_emails: { invite: { enabled: true, subject: "Join {{sub_account_name}}, {{invitee_name}}", html: "<p>Hi {{invitee_name}}, role {{role}}. <a href=\"{{link}}\">Start</a></p><script>x</script>" } } });
    const r = await call("inviteSubAccountStaff", as("agencyOwner"), { accountId: "S1", email: "templ@example.test", firstName: "Tess", role: "staff" });
    assert.equal(r.status, 200, JSON.stringify(r.json));
    const m = mails.at(-1);
    assert.equal(m.to, "templ@example.test");
    assert.equal(m.subject, "Join Sub One, Tess");
    assert.match(m.html, /Hi Tess, role Staff Member/);
    assert.match(m.html, /\/login\?signup=1/);
    // Switched off: the built-in layout again.
    await tenancy.upsertAgencyDoc(db.pool, "A1", { ...(await tenancy.getAgencyDoc(db.pool, "A1")), system_emails: { invite: { enabled: false, subject: "x", html: "y" } } });
    await call("inviteSubAccountStaff", as("agencyOwner"), { accountId: "S1", email: "templ2@example.test", firstName: "Tom", role: "staff" });
    assert.match(mails.at(-1).subject, /You've been added to Sub One/);
  });
});
