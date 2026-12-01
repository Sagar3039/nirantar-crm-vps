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
import { createSecretBox } from "../../../server/src/lib/secretBox.js";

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
    TwilioCredentials: [
      rec("TwilioCredentials", "tc1", { sub_account_id: "S1", agency_id: "A1", account_sid: "AC" + "1".repeat(32), auth_token: "fixture-token", api_key_sid: "SK1", api_secret: "fixture-api-secret",
        default_number: "+15550001111", assigned_numbers: ["+15550001111", "+15550003333"], phone_numbers: [{ phone_number: "+15550001111" }], status: "active", updated_at: T0 }),
      rec("TwilioCredentials", "tcd", { sub_account_id: "agency_default:A1", agency_id: "A1", account_sid: "AC" + "2".repeat(32), auth_token: "fixture-default-token", default_number: "+15550002222", updated_at: T0 }),
      rec("TwilioCredentials", "tcx", { sub_account_id: "GONE", auth_token: "x" }),
    ],
    ConversationState: [rec("ConversationState", "S1_k1", { sub_account_id: "S1", contact_id: "k1", read_by: { u1: 1700000000000 }, last_read_at: 1700000000000, last_read_by: "u1", updated_at: T0 })],
    SmsInboundSeen: [rec("SmsInboundSeen", "SMseen1", { sub_account_id: "S1", at: T0, expires_at: FUTURE }), rec("SmsInboundSeen", "SMold", { sub_account_id: "S1", at: T0, expires_at: PAST })],
    ScheduledMessage: [rec("ScheduledMessage", "sm1", { sub_account_id: "S1", contact_id: "k1", channel: "sms", to: "+919876543210", body: "later", send_at: FUTURE, status: "scheduled", created_by: "u1", created_at: T0 })],
    CallRecording: [rec("CallRecording", "RE1", { sub_account_id: "S1", call_sid: "CA1", kind: "call", trigger: "auto", status: "completed", direction: "outbound", from_number: "+15550001111", to_number: "+919876543210", duration_seconds: 12, channels: 2, created_date: T0, legal_hold: true, legal_hold_reason: "Dispute" })],
    TriggerLink: [rec("TriggerLink", "tl1", { sub_account_id: "S1", key: "ABCDEF123456", name: "Offer", target_url: "https://example.test/offer", click_count: 3, unique_click_count: 2, created_date: T0 })],
    SmsProviderConfig: [rec("SmsProviderConfig", "S1", { sub_account_id: "S1", provider: "msg91", msg91_auth_key: "fixturemsg91key", webhook_token: "fixture-webhook-token", default_country_code: "91" })],
    DltRegistry: [rec("DltRegistry", "S1", { sub_account_id: "S1", entity_id: "1201160000000000001", headers: ["ACMEIN"] })],
    DltTemplate: [rec("DltTemplate", "S1_1207160000000000001", { sub_account_id: "S1", template_id: "1207160000000000001", name: "OTP", content: "Code {#var#}", category: "transactional", headers: ["ACMEIN"], msg91_template_id: "msgtpl00001", msg91_vars: ["otp"], active: true })],
    EmailSettings: [
      rec("EmailSettings", "es1", { sub_account_id: "S1", mode: "platform", provider: "ses", from_email: "hi@acme.example", sender_name: "Acme", api_key: "fixture-sendgrid-key" }),
      rec("EmailSettings", "es2", { sub_account_id: "agency_default:A1", agency_id: "A1", mode: "own", provider: "ses", from_email: "team@agency.example", ses: { access_key_id: "AKIAFIXTURE000000001", secret_access_key: "fixture-aws-secret-0123456789abcdefghij", region: "ap-south-1" } }),
    ],
    EmailDomain: [rec("EmailDomain", "acme.example", { domain: "acme.example", owner_key: "S1", sub_account_id: "S1", token: "tok123", verified: true, dkim_status: "SUCCESS" })],
    Automation: [
      rec("Automation", "wf1", { sub_account_id: "S1", name: "Welcome", status: "active", owner_uid: "u1", created_at: T0, updated_at: T0, enrolled_total: 3,
        triggers: [{ id: "t1", type: "inbound_webhook", config: { webhook_secret: "fixture-hook-secret" } }, { id: "t2", type: "tag_added", config: { tag: "new" } }], steps: [{ id: "s1", kind: "action", type: "add_tag", config: { tag: "x" } }], settings: {} }),
      rec("Automation", "wf9", { sub_account_id: "GONE", name: "Orphan" }),
    ],
    AutomationVersion: [rec("AutomationVersion", "v1", { automation_id: "wf1", label: "Published", name: "Welcome", steps: [], triggers: [{ id: "t1", type: "inbound_webhook", config: { webhook_secret: "fixture-hook-secret" } }], settings: {}, created_by: "o@example.test", created_at: T0 })],
    AutomationRun: [
      rec("AutomationRun", "run1", { sub_account_id: "S1", automation_id: "wf1", automation_name: "Welcome", contact_id: "k1", contact_name: "Asha", status: "waiting", resume_at: FUTURE, current_node_id: "s1", steps: [{ index: 0, message: "Waiting" }], trigger_type: "tag_added", trigger_payload: {}, created_at: T0, is_test: false, watch_events: [] }),
      rec("AutomationRun", "run2", { sub_account_id: "S1", automation_id: "wf1", contact_id: "k2", status: "success", created_at: T0, finished_at: T0 }),
    ],
    Pipeline: [
      rec("Pipeline", "S1_cold", { sub_account_id: "S1", name: "Cold", is_default: true, stages: [{ id: "st1", name: "New", order: 0 }], lost_reasons: [], created_at: T0, preset_id: "cold" }),
      rec("Pipeline", "S1_warm", { sub_account_id: "S1", name: "Warm", is_default: true, stages: [], created_at: T0 }),
    ],
    Deal: [
      rec("Deal", "d1", { sub_account_id: "S1", title: "Big", value: 1200, status: "open", pipeline_id: "S1_cold", stage_id: "st1", stage: "New", contact_id: "k1", tags: ["hot"], created_at: T0, updated_at: T0, notes: "n" }),
      rec("Deal", "d2", { sub_account_id: "S1", title: "Odd", status: "weird", probability: 400, company_id: "C9", created_at: T0 }),
    ],
    MetaConnection: [rec("MetaConnection", "pg1", { sub_account_id: "S1", page_id: "pg1", page_name: "Acme", page_token: "fixture-page-token", status: "connected" })],
    LeadAdsForm: [
      rec("LeadAdsForm", "pg1_lf1", { sub_account_id: "S1", page_id: "pg1", page_name: "Acme", form_id: "lf1", form_name: "Spring form", questions: [{ key: "budget", label: "Budget", type: "CUSTOM" }],
        mapping: { budget: "custom:cf1", city: "skip" }, tags: ["Spring"], pipeline_id: "S1_cold", stage_id: "st1", enabled: true, configured: true, last_lead_at: T0, updated_at: T0,
        import: { status: "running", imported: 3 }, import_next_ms: 1 }),
    ],
    LeadAdsLead: [rec("LeadAdsLead", "lead1", { sub_account_id: "S1", page_id: "pg1", form_id: "lf1", leadgen_id: "lead1", status: "saved", contact_id: "k1", contact_name: "Asha", received_at: T0, processed_at: T0, next_retry_ms: 5 })],
    Form: [rec("Form", "F1", { sub_account_id: "S1", name: "Contact us", status: "published", steps: [{ id: "st", fields: [] }], settings: { notify_emails: ["o@example.test"] }, submission_count: 2, created_at: T0, updated_at: T0 })],
    CustomField: [rec("CustomField", "cf1", { sub_account_id: "S1", field_name: "Budget", field_type: "number", object_type: "contact" }), rec("CustomField", "cf2", { field_name: "Shared", field_type: "text" })],
    Site: [rec("Site", "site1", { sub_account_id: "S1", type: "funnel", name: "Webinar", slug: "webinar", status: "published", pages: [{ id: "p1", name: "Home", sections: [] }], published_slug: "webinar", created_at: T0, updated_at: T0, template: "webinar" }),
      rec("Site", "site9", { sub_account_id: "GONE", type: "funnel", name: "Orphan" })],
    SitePage: [rec("SitePage", "site1_p1", { sub_account_id: "S1", site_id: "site1", page_id: "p1", site_slug: "webinar", name: "Home", slug: "home", published: true, published_at: T0, views: 5, daily: { "2026-01-02": { views: 5 } } })],
    SiteSlug: [rec("SiteSlug", "S1__webinar", { sub_account_id: "S1", site_id: "site1", slug: "webinar", first_page_slug: "home", pages: { home: "p1" }, nav: [{ name: "Home", slug: "home" }] })],
    SiteDomain: [rec("SiteDomain", "www.webinar.test", { sub_account_id: "S1", site_id: "site1", site_slug: "webinar", domain: "www.webinar.test", verified: true, requested_at: T0 })],
    Course: [rec("Course", "c1", { sub_account_id: "S1", title: "Yoga", status: "published", order: 2, created_at: T0 })],
    Lesson: [rec("Lesson", "l1", { sub_account_id: "S1", course_id: "c1", title: "Breathe", drip_days: 2, files: [{ name: "n", url: URL_TOKEN }], created_at: T0 })],
    Offer: [rec("Offer", "o1", { sub_account_id: "S1", name: "Gold", course_ids: ["c1"], price_type: "free", status: "active", created_at: T0 })],
    Member: [rec("Member", "m1", { sub_account_id: "S1", email: "Asha@Example.test", uid: "fbuid1", status: "active", created_at: T0 })],
    MemberAccess: [rec("MemberAccess", "m1_o1", { sub_account_id: "S1", member_id: "m1", offer_id: "o1", course_ids: ["c1"], source: "purchase", transaction_id: "tx1", created_at: T0, revoked_at: null })],
    LessonProgress: [rec("LessonProgress", "m1_l1", { sub_account_id: "S1", member_id: "m1", course_id: "c1", lesson_id: "l1", completed_at: T0 })],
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
  process.env.CREDENTIALS_KEY = "33".repeat(32); // a test key (the real one is read from the VPS by to-vps.sh)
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
  // the whole Activity collection (one table, migration 102): history of contacts that are gone is kept
  assert.equal(r.collections.Activity.accepted, 4);
  assert.deepEqual(r.collections.Activity.rejected, {});
  assert.equal(r.collections.Automation.accepted, 1);
  assert.equal(r.collections.AutomationRun.accepted, 1);
  assert.equal(r.collections.AutomationRun.skipped["finished run (history not loaded; --all-runs)"], 1);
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
  const acts = (await db.query("SELECT * FROM activities ORDER BY id")).rows;
  assert.deepEqual(acts.map((a) => a.id), ["a1", "a2", "a3", "a4"]);
  assert.equal(acts[0].body, "Called, will buy");
  assert.equal(acts[0].title, "Note");
  assert.equal(acts[0].data.owner_email, "o@example.test");
  assert.equal((await db.query("SELECT body FROM contact_activities WHERE id = 'a1'")).rows[0].body, "Called, will buy", "the compatibility view");
  const conv = (await db.query("SELECT conv_key, last_message_id FROM conversations WHERE sub_account_id = 'S1' ORDER BY conv_key")).rows;
  assert.ok(conv.some((c) => c.conv_key === "k1" && c.last_message_id === "a1"), "the conversation summary fills itself from the triggers");
  assert.equal((await db.query("SELECT name FROM companies WHERE id = 'C1'")).rows[0].name, "Acme");
  const u1 = await getUserDoc(db, "u1");
  assert.equal(u1.email, "owner@example.test");
  assert.equal(u1.subaccount_access.S1.role, "sub_account_admin");
  assert.deepEqual(await getLocks(db, "S2"), { users: false, all: true });
  // Firestore updateTime kept per document for the delta pass
  const ver = (await db.query("SELECT collection, count(*)::int n, min(update_time) t FROM import_doc_versions GROUP BY 1 ORDER BY 1")).rows;
  assert.deepEqual(ver.map((v) => `${v.collection}:${v.n}`), ["Activity:4", "Agency:2", "Automation:1", "AutomationRun:1", "AutomationVersion:1", "CallRecording:1", "Company:1", "Contact:4", "ConversationState:1", "Course:1", "CustomField:2", "Deal:2", "DltRegistry:1", "DltTemplate:1", "EmailDomain:1", "EmailSettings:2", "Form:1", "LeadAdsForm:1", "LeadAdsLead:1", "Lesson:1", "LessonProgress:1", "Member:1", "MemberAccess:1", "MetaConnection:1", "Offer:1", "Pipeline:2", "RecycleBin:2", "ScheduledMessage:1", "Site:1", "SiteDomain:1", "SitePage:1", "SiteSlug:1", "SmsInboundSeen:1", "SmsProviderConfig:1", "SubAccount:2", "SystemSettings:1", "TenantLock:1", "TriggerLink:1", "TwilioCredentials:2", "Users:1"]);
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

test("conversations, workflows, opportunities and intake: secrets sealed, pending sends canceled, active runs only, one default pipeline", async () => {
  const r = await runLoad(base(), quiet);
  const db = pg.pool;
  assert.equal(r.outboxEventsWritten, 0);
  const cred = (await db.query("SELECT * FROM twilio_credentials WHERE cred_key = 'S1'")).rows[0];
  assert.match(cred.auth_token_enc, /^v1\./);
  assert.ok(!JSON.stringify(cred).includes("fixture-token"), "never stored in clear");
  assert.equal(createSecretBox(process.env.CREDENTIALS_KEY).open(cred.auth_token_enc), "fixture-token");
  assert.equal((await db.query("SELECT count(*)::int n FROM twilio_credentials WHERE cred_key = 'agency_default:A1'")).rows[0].n, 1);
  assert.deepEqual((await db.query("SELECT digits FROM phone_number_assignments WHERE sub_account_id = 'S1' ORDER BY 1")).rows.map((x) => x.digits), ["15550001111", "15550003333"]);
  assert.equal(r.collections.TwilioCredentials.rejected["sub-account not in the SubAccount export"], 1);
  assert.equal((await db.query("SELECT last_read_by FROM conversation_states WHERE id = 'S1_k1'")).rows[0].last_read_by, "u1");
  assert.deepEqual((await db.query("SELECT message_sid FROM sms_inbound_seen")).rows.map((x) => x.message_sid), ["SMseen1"], "expired markers are not loaded");
  assert.equal((await db.query("SELECT status FROM scheduled_messages WHERE id = 'sm1'")).rows[0].status, "canceled", "Firebase still sends it");
  const recRow = (await db.query("SELECT status, legal_hold, data FROM call_recordings WHERE recording_sid = 'RE1'")).rows[0];
  assert.equal(recRow.status, "completed");
  assert.equal(recRow.legal_hold, true, "a held recording stays held (the retention sweep skips it)");
  assert.equal(recRow.data.legal_hold_reason, "Dispute");
  assert.deepEqual((await db.query("SELECT lower(key) AS key, click_count FROM trigger_links WHERE id = 'tl1'")).rows[0], { key: "abcdef123456", click_count: 3 });
  const smsCfg = (await db.query("SELECT * FROM sms_provider_configs WHERE sub_account_id = 'S1'")).rows[0];
  assert.equal(smsCfg.provider, "msg91");
  assert.ok(!JSON.stringify(smsCfg).includes("fixturemsg91key") && !JSON.stringify(smsCfg).includes("fixture-webhook-token"), "MSG91 key and token sealed");
  assert.equal(createSecretBox(process.env.CREDENTIALS_KEY).open(smsCfg.msg91_auth_key_enc), "fixturemsg91key");
  assert.equal((await db.query("SELECT msg91_template_id FROM dlt_templates WHERE id = 'S1_1207160000000000001'")).rows[0].msg91_template_id, "msgtpl00001");
  assert.equal((await db.query("SELECT entity_id FROM dlt_registry WHERE sub_account_id = 'S1'")).rows[0].entity_id, "1201160000000000001");
  const es = (await db.query("SELECT * FROM email_sender_settings WHERE sub_account_id = 'S1'")).rows[0];
  assert.equal(es.from_email, "hi@acme.example");
  assert.ok(!JSON.stringify(es).includes("fixture-sendgrid-key"));
  assert.equal((await db.query("SELECT verified FROM email_domains WHERE domain = 'acme.example'")).rows[0].verified, false, "re-verified on the VPS before use");
  const wf = (await db.query("SELECT * FROM automations WHERE id = 'wf1'")).rows[0];
  assert.equal(wf.status, "active");
  assert.deepEqual(wf.trigger_types.sort(), ["inbound_webhook", "tag_added"]);
  assert.ok(!JSON.stringify(wf.doc).includes("fixture-hook-secret"), "webhook secret not in the document");
  assert.equal((await db.query("SELECT secret FROM automation_secrets WHERE automation_id = 'wf1'")).rows[0].secret, "fixture-hook-secret");
  assert.equal(wf.enrolled_total, 3);
  const ver = (await db.query("SELECT sub_account_id, triggers FROM automation_versions WHERE id = 'v1'")).rows[0];
  assert.equal(ver.sub_account_id, "S1");
  assert.ok(!JSON.stringify(ver.triggers).includes("fixture-hook-secret"));
  const runs = (await db.query("SELECT id, status, lock_record FROM automation_runs")).rows;
  assert.deepEqual(runs, [{ id: "run1", status: "waiting", lock_record: "" }]);
  const pipes = (await db.query("SELECT id, is_default FROM pipelines ORDER BY id")).rows;
  assert.deepEqual(pipes, [{ id: "S1_cold", is_default: true }, { id: "S1_warm", is_default: false }]);
  const d1 = (await db.query("SELECT * FROM deals WHERE id = 'd1'")).rows[0];
  assert.equal(Number(d1.value), 1200);
  assert.equal(d1.extra.notes, "n");
  const d2 = (await db.query("SELECT status, probability, company_id, extra FROM deals WHERE id = 'd2'")).rows[0];
  assert.deepEqual([d2.status, d2.probability, d2.company_id, d2.extra.original_status, d2.extra.company_id], ["open", null, null, "weird", "C9"]);
  assert.equal((await db.query("SELECT name FROM forms WHERE id = 'F1'")).rows[0].name, "Contact us");
  const page = (await db.query("SELECT * FROM lead_ads_pages WHERE page_id = 'pg1'")).rows[0];
  assert.match(page.page_token_enc, /^v1\./);
  assert.ok(!JSON.stringify(page).includes("fixture-page-token"), "Page token never stored in clear");
  assert.equal(createSecretBox(process.env.CREDENTIALS_KEY).open(page.page_token_enc), "fixture-page-token");
  // lead ads form settings: the mapping ingestion reads; Firebase's running import is not copied; the lead log is not queued
  const lf = (await db.query("SELECT * FROM lead_ads_forms WHERE id = 'pg1_lf1'")).rows[0];
  assert.deepEqual([lf.mapping, lf.tags, lf.pipeline_id, lf.stage_id, lf.configured, lf.import], [{ budget: "custom:cf1", city: "skip" }, ["Spring"], "S1_cold", "st1", true, null]);
  const lead = (await db.query("SELECT * FROM lead_ads_leads WHERE leadgen_id = 'lead1'")).rows[0];
  assert.deepEqual([lead.status, lead.contact_id, lead.next_retry_at], ["saved", "k1", null]);
  // a newer save on the VPS survives a re-run of the import
  await db.query("UPDATE lead_ads_forms SET mapping = '{\"budget\": \"tag\"}', updated_at = now() WHERE id = 'pg1_lf1'");
  // own email keys: sealed with the target's CREDENTIALS_KEY, mode kept
  const box = createSecretBox(process.env.CREDENTIALS_KEY);
  assert.equal(box.open(es.sendgrid_key_enc), "fixture-sendgrid-key");
  assert.equal(es.mode, "platform");
  const ag = (await db.query("SELECT * FROM email_sender_settings WHERE sub_account_id = 'agency_default:A1'")).rows[0];
  assert.deepEqual([ag.mode, ag.provider, ag.ses_region, box.open(ag.ses_key_id_enc), box.open(ag.ses_secret_enc)], ["own", "ses", "ap-south-1", "AKIAFIXTURE000000001", "fixture-aws-secret-0123456789abcdefghij"]);
  assert.ok(!JSON.stringify(ag).includes("fixture-aws-secret"), "AWS secret never stored in clear");
  assert.deepEqual((await db.query("SELECT id, sub_account_id, name FROM custom_field_defs ORDER BY id")).rows, [{ id: "cf1", sub_account_id: "S1", name: "Budget" }, { id: "cf2", sub_account_id: null, name: "Shared" }]);
  // re-run: nothing changes
  const again = await runLoad(base(), quiet);
  assert.equal(again.collections.Activity.inserted + again.collections.Activity.updated, 0);
  assert.equal(again.collections.Automation.updated + again.collections.Deal.updated + again.collections.Pipeline.updated, 0);
  assert.equal((await db.query("SELECT mapping FROM lead_ads_forms WHERE id = 'pg1_lf1'")).rows[0].mapping.budget, "tag", "the VPS save is kept");
  const v = await runVerify({ ...base(), sample: "10" }, quiet);
  assert.deepEqual(v.problems.filter((p) => !/^search|contact/.test(p)), []);
  assert.equal(v.more.Activity.db, 4);
  assert.equal(v.more.Automation.export, 1);
  assert.equal(v.activitySample.identical, v.activitySample.size);
});

test("sites and memberships: published pages, slugs, verified domains, content, members and grants (legacy transaction_id folded)", async () => {
  const r = await runLoad({ ...base(), only: "tenancy,sites,memberships" }, quiet);
  const db = pg.pool;
  assert.equal(r.outboxEventsWritten, 0);
  assert.equal(r.collections.Site.accepted, 1);
  assert.equal(r.collections.Site.rejected["sub-account not in the SubAccount export"], 1);
  const site = (await db.query("SELECT * FROM sites WHERE id = 'site1'")).rows[0];
  assert.equal(site.data.template, "webinar");
  assert.equal((await db.query("SELECT views FROM site_pages WHERE id = 'site1_p1'")).rows[0].views, 5);
  assert.equal((await db.query("SELECT verified FROM site_domains WHERE domain = 'www.webinar.test'")).rows[0].verified, true);
  assert.equal((await db.query("SELECT first_page_slug FROM site_slugs WHERE sub_account_id = 'S1' AND slug = 'webinar'")).rows[0].first_page_slug, "home");
  const lesson = (await db.query("SELECT * FROM lessons WHERE id = 'l1'")).rows[0];
  assert.equal(lesson.drip_days, 2);
  assert.match(lesson.files[0].url, /^\/api\/v1\/files\/accounts\/S1\//, "storage links rewritten");
  assert.equal((await db.query("SELECT email FROM members WHERE id = 'm1'")).rows[0].email, "asha@example.test");
  assert.deepEqual((await db.query("SELECT transaction_ids FROM member_access WHERE id = 'm1_o1'")).rows[0].transaction_ids, ["tx1"]);
  assert.equal((await db.query("SELECT count(*)::int n FROM lesson_progress")).rows[0].n, 1);
  const again = await runLoad({ ...base(), only: "sites,memberships" }, quiet);
  assert.equal(again.collections.Member.accepted, 1);
});
