/**
 * GoHighLevel-style audit logs (functions/src/audit, functions/src/wave/audit.js):
 *   field diffs and ignored bookkeeping, entries per collection, who did it (browser auth context, stamps that cannot
 *   be spoofed, workflows, bulk actions, the public API, system jobs), the trigger handler, writeAudit's new shape,
 *   the filtered / paged query, who may read which log, and CSV exports.
 */
const test = require("node:test");
const assert = require("node:assert");
const { makeAgencyDb } = require("./helpers/agencyFakeDb");
const model = require("../src/audit/model");
const records = require("../src/audit/records");
const { createAttribution, isClientWrite } = require("../src/audit/attribution");
const { createAuditLogQuery, normalizeFilters, normalizeEntry } = require("../src/audit/query");
const { createAuditExports, csvCell, formatWhen } = require("../src/audit/exports");
const auditContext = require("../src/audit/context");
const { buildAuditDoc, writeAudit } = require("../src/lib/audit");
const wave = require("../src/wave/audit");

const T0 = Date.UTC(2026, 10, 21, 15, 18); // Nov 21, 2026 8:48 PM IST

// ------------------------------------------------------------------------------------------------------ model --

test("diffFields: only real changes, bookkeeping ignored, nested maps one level, secrets hidden, values cut", () => {
  const before = { first_name: "Ann", updated_at: "1", last_activity_at: "a", score: 3, automation_meta: { write_id: "w1" }, custom_fields: { budget: 10, color: "red" }, api_key: "old", notes: "x" };
  const after = { first_name: "Anna", updated_at: "2", last_activity_at: "b", score: 9, automation_meta: { write_id: "w2" }, custom_fields: { budget: 20, color: "red" }, api_key: "new", notes: "y".repeat(400), message_count: 4, last_review_request_at: "z" };
  const rows = model.diffFields(before, after);
  assert.deepStrictEqual(rows.map((r) => r.field), ["api_key", "custom_fields.budget", "first_name", "notes"]);
  assert.deepStrictEqual(rows.find((r) => r.field === "api_key"), { field: "api_key", label: "Api Key", before: "[hidden]", after: "[hidden]" });
  assert.strictEqual(rows.find((r) => r.field === "custom_fields.budget").label, "Custom Field: Budget");
  assert.strictEqual(rows.find((r) => r.field === "first_name").before, "Ann");
  assert.ok(rows.find((r) => r.field === "notes").after.length <= model.MAX_VALUE_CHARS + 1);
  assert.deepStrictEqual(model.diffFields({ updated_at: 1, score: 1 }, { updated_at: 2, score: 2 }), []);
  // map key order and Firestore Timestamps do not count as changes
  const ts = (ms) => ({ toDate: () => new Date(ms) });
  assert.deepStrictEqual(model.diffFields({ a: { x: 1, y: 2 }, when: ts(5) }, { a: { y: 2, x: 1 }, when: ts(5) }), []);
  assert.strictEqual(model.sanitizeValue(ts(T0)), new Date(T0).toISOString());
});

test("catalog: modules / labels for new and older action names", () => {
  assert.strictEqual(model.moduleForAction("contact.tag_added"), "contacts");
  assert.strictEqual(model.actionLabel("contact.tag_added"), "Tag Added");
  assert.strictEqual(model.moduleForAction("team.invite"), "users");
  assert.strictEqual(model.moduleForAction("subaccount.recording_played"), "recordings");
  assert.strictEqual(model.moduleForAction("settings.dlt_registry"), "settings");
  assert.strictEqual(model.moduleForAction("bulk_action.completed"), "bulk_actions");
  assert.strictEqual(model.actionLabel("settings.dlt_template_saved"), "Dlt Template Saved");
  for (const [code, a] of Object.entries(model.catalog.actions)) {
    assert.ok(model.MODULE_IDS.has(a.module), `${code} -> unknown module ${a.module}`);
    assert.ok(["create", "update", "delete", "event"].includes(a.kind), `${code} kind`);
  }
});

test("actors: labels, keys, platform admins flagged when working in another agency", () => {
  const u = model.userActor("u1", { first_name: "Tuhin", last_name: "Das", email: "t@x.com", role: "staff", agency_id: "A" }, { tenantAgencyId: "A" });
  assert.deepStrictEqual([u.type, u.name, u.label, model.actorKey(u)], ["user", "Tuhin Das", "Web User", "user:u1"]);
  assert.strictEqual(model.userActor("u1", {}, { source: "mobile" }).label, "Mobile User");
  const pa = model.userActor("p1", { role: "platform_admin", agency_id: "P" }, { tenantAgencyId: "A" });
  assert.deepStrictEqual([pa.type, pa.impersonated, pa.label, model.actorKey(pa)], ["platform_admin", true, "Platform Admin", "user:p1"]);
  assert.strictEqual(model.userActor("p1", { role: "platform_admin", agency_id: "A" }, { tenantAgencyId: "A" }).impersonated, false);
  assert.deepStrictEqual([model.workflowActor("w1", "Welcome").label, model.actorKey(model.workflowActor("w1"))], ["Workflow", "workflow:w1"]);
  assert.strictEqual(model.systemActor().name, "System");
  assert.strictEqual(model.normalizeActor({ type: "user", id: "u1", source: "bulk_action" }).label, "Bulk Action");
});

test("stamps: only the write that set one counts; workflow writes by their write id", () => {
  const s1 = { ...model.stampFields({ type: "user", id: "u1", source: "bulk_action", ref: "b1" }, new Date(T0)) };
  assert.deepStrictEqual(model.freshStamp(null, { ...s1 }), { by: "u1", source: "bulk_action", ref: "b1", name: "Unknown" });
  assert.strictEqual(model.freshStamp({ ...s1 }, { ...s1, first_name: "x" }), null, "carried over unchanged");
  // changing updated_by alone (without a new updated_by_at) never makes a stamp new
  assert.strictEqual(model.freshStamp({ ...s1 }, { ...s1, updated_by: "victim" }), null);
  // without updated_by_at (the field firestore.rules checks) stamp fields are inert
  assert.strictEqual(model.freshStamp(null, { updated_by: "victim", updated_by_source: "bulk_action", updated_by_ref: "b1" }), null);
  const s2 = model.stampFields({ type: "user", id: "u2", source: "web" }, new Date(T0 + 1000));
  assert.strictEqual(model.freshStamp(s1, s2).by, "u2");
  assert.deepStrictEqual(model.freshWorkflowWrite({ automation_meta: { write_id: "a" } }, { automation_meta: { write_id: "b", automation_id: "w1", last_run_id: "r1" } }), { automationId: "w1", runId: "r1" });
  assert.strictEqual(model.freshWorkflowWrite({ automation_meta: { write_id: "b", automation_id: "w1" } }, { automation_meta: { write_id: "b", automation_id: "w1" } }), null);
});

// ---------------------------------------------------------------------------------------------------- records --

test("contacts: created / imported / deleted, tag added + removed, DND, owner and field edits as separate entries", () => {
  const base = { first_name: "Michel", last_name: "Mercurio", email: "m@x.com", tags: ["lead"], sub_account_id: "S1" };
  assert.strictEqual(records.contactEntries("c1", null, base)[0].action, "contact.created");
  assert.strictEqual(records.contactEntries("c1", null, { ...base, created_source: "import" })[0].action, "contact.imported");
  const del = records.contactEntries("c1", base, null)[0];
  assert.deepStrictEqual([del.action, del.documentName], ["contact.deleted", "Michel Mercurio"]);
  const out = records.contactEntries("c1", base, {
    ...base, tags: ["vip", "hot"], dnd_settings: { all: true }, assigned_to: "u9", phone: "+91 98", full_name: "Michel Mercurio", updated_at: "x",
  });
  assert.deepStrictEqual(out.map((e) => e.action), ["contact.tag_added", "contact.tag_removed", "contact.dnd_changed", "contact.owner_changed", "contact.updated"]);
  assert.match(out[0].summary, /Tags added: vip, hot/);
  assert.deepStrictEqual(out[0].changes[0], { field: "tags", label: "Tags", before: ["lead"], after: ["vip", "hot"] });
  assert.deepStrictEqual(out[4].changes.map((c) => c.field), ["full_name", "phone"]);
  // a first-name edit does not also list the derived full name
  assert.deepStrictEqual(records.contactEntries("c1", base, { ...base, first_name: "M", full_name: "M Mercurio" })[0].changes.map((c) => c.field), ["first_name"]);
  // bookkeeping only: nothing
  assert.deepStrictEqual(records.contactEntries("c1", base, { ...base, last_activity_at: "z", score: 50, updated_at: "y", unread_count: 3 }), []);
});

test("opportunities, appointments, workflows, campaigns, forms", () => {
  const deal = { title: "Big deal", stage_id: "s1", stage_name: "New", status: "open", value: 100, sub_account_id: "S1", contact_id: "c1" };
  const d = records.dealEntries("d1", deal, { ...deal, stage_id: "s2", stage_name: "Won", status: "won", value: 250, owner_id: "u2", stage_entered_at: "x" });
  assert.deepStrictEqual(d.map((e) => e.action), ["opportunity.stage_changed", "opportunity.status_changed", "opportunity.value_changed", "opportunity.owner_changed"]);
  assert.match(d[0].summary, /New -> Won/);
  assert.deepStrictEqual(d[0].links, { contact_id: "c1" });

  const appt = { title: "Demo", start_time: "2026-11-22T10:00:00.000Z", status: "confirmed", sub_account_id: "S1" };
  assert.deepStrictEqual(records.appointmentEntries("a1", appt, { ...appt, status: "cancelled", cancelled_at: "x" }).map((e) => e.action), ["appointment.cancelled"]);
  assert.deepStrictEqual(records.appointmentEntries("a1", appt, { ...appt, start_time: "2026-11-23T10:00:00.000Z", previous_start_time: appt.start_time, reminders_sent: {} }).map((e) => e.action), ["appointment.rescheduled"]);

  const wf = { name: "Welcome", status: "draft", steps: [{ id: 1 }], sub_account_id: "S1" };
  assert.deepStrictEqual(records.workflowEntries("w1", wf, { ...wf, status: "active", published_at: "x" }).map((e) => e.action), ["workflow.published"]);
  assert.deepStrictEqual(records.workflowEntries("w1", { ...wf, status: "active" }, { ...wf, status: "draft" }).map((e) => e.action), ["workflow.unpublished"]);
  const edit = records.workflowEntries("w1", wf, { ...wf, steps: [{ id: 1 }, { id: 2 }], trigger_types: ["x"] });
  assert.deepStrictEqual([edit[0].action, edit[0].dedupe, edit[0].changes[0].before, edit[0].changes[0].after], ["workflow.edited", true, "1 step", "2 steps"]);
  assert.strictEqual(records.workflowEntries("w1", wf, { ...wf, deleted_at: "now" })[0].action, "workflow.deleted", "soft delete");
  assert.deepStrictEqual(records.workflowEntries("w1", wf, { ...wf, stats: { enrolled: 4 }, enrolled_total_count: 9 }), []);

  const camp = { name: "Nov blast", status: "draft", sub_account_id: "S1" };
  assert.strictEqual(records.campaignEntries("k1", camp, { ...camp, status: "scheduled", scheduled_at: "x" })[0].action, "campaign.scheduled");
  assert.strictEqual(records.campaignEntries("k1", { ...camp, status: "scheduled" }, { ...camp, status: "sending" })[0].action, "campaign.sent");
  assert.deepStrictEqual(records.campaignEntries("k1", { ...camp, status: "sending" }, { ...camp, status: "sent", sent_count: 40 }), []);

  const form = { name: "Contact us", status: "draft", sub_account_id: "S1" };
  assert.strictEqual(records.formEntries("f1", form, { ...form, status: "published" })[0].action, "form.published");
  assert.deepStrictEqual(records.formEntries("f1", form, { ...form, submission_count: 5, last_submission_at: "x" }), []);
});

test("payments, documents and settings-like records", () => {
  const inv = { number: "INV-7", contact_name: "Ann", status: "draft", total_cents: 1000, account_id: "S1" };
  assert.strictEqual(records.tenantOf("PayInvoice", inv), "S1");
  assert.deepStrictEqual(["sent", "paid", "void", "refunded"].map((s) => records.invoiceEntries("i1", inv, { ...inv, status: s })[0].action), ["invoice.sent", "invoice.paid", "invoice.voided", "invoice.refunded"]);
  assert.strictEqual(records.invoiceEntries("i1", inv, { ...inv, status: "draft", send_lock_until: "x", last_delivery: {} }).length, 0);
  assert.strictEqual(records.invoiceEntries("i1", null, inv)[0].documentName, "Invoice INV-7 - Ann");
  assert.deepStrictEqual(records.invoiceEntries("e1", null, { ...inv, type: "estimate" }), []);

  const doc = { title: "NDA", status: "draft", blocks: [{}, {}], sub_account_id: "S1" };
  assert.strictEqual(records.documentEntries("d1", doc, { ...doc, status: "completed", field_values: { sig: "x" } })[0].action, "document.completed");

  const cv = records.COLLECTIONS.CustomValue.build("v1", { name: "Stripe secret", value: "sk_1", sub_account_id: "S1" }, { name: "Stripe secret", value: "sk_2", sub_account_id: "S1" });
  assert.deepStrictEqual(cv[0].changes, [{ field: "value", label: "Value", before: "[hidden]", after: "[hidden]" }]);
  const pipe = records.pipelineEntries("p1", { name: "Sales", stages: [{ name: "New" }], sub_account_id: "S1" }, { name: "Sales", stages: [{ name: "New" }, { name: "Won" }], sub_account_id: "S1" });
  assert.deepStrictEqual(pipe[0].changes[0], { field: "stages", label: "Stages", before: ["New"], after: ["New", "Won"] });
  assert.strictEqual(records.COLLECTIONS.MediaFile.build("m1", null, { name: "logo.png", sub_account_id: "S1" })[0].action, "media.uploaded");
  assert.strictEqual(records.COLLECTIONS.Tag.build("t1", { name: "vip", sub_account_id: "S1" }, null)[0].action, "tag.deleted");
});

// ------------------------------------------------------------------------------------------------ attribution --

function attributionDb() {
  const db = makeAgencyDb();
  db.store.set("Users/u1", { first_name: "Tuhin", last_name: "Das", email: "tuhin@x.com", role: "staff", agency_id: "A" });
  db.store.set("Users/pa", { display_name: "Plat Admin", email: "pa@x.com", role: "platform_admin", agency_id: "P" });
  db.store.set("Automation/w1", { name: "445997cc New lead nurture", sub_account_id: "S1" });
  db.store.set("SubAccount/S1", { name: "F2 Franchising", agency_id: "A" });
  return db;
}

test("attribution: a browser write is the signed-in person, whatever its stamp claims", async () => {
  const attrib = createAttribution({ db: attributionDb() });
  const after = { first_name: "x", ...model.stampFields({ type: "user", id: "someoneElse", source: "web" }) };
  const who = await attrib.resolve({ authType: "unknown", authId: "u1", before: {}, after, tenantAgencyId: "A" });
  assert.deepStrictEqual([who.actor.id, who.actor.name, who.actor.label, who.actor.email], ["u1", "Tuhin Das", "Web User", "tuhin@x.com"]);
  const mobile = await attrib.resolve({ authType: "unknown", authId: "u1", before: {}, after: { ...model.stampFields({ type: "user", id: "u1", source: "mobile" }) } });
  assert.strictEqual(mobile.actor.label, "Mobile User");
  // a spoofed workflow marker on a browser write changes nothing either
  const wf = await attrib.resolve({ authType: "unknown", authId: "u1", before: {}, after: { automation_meta: { write_id: "z", automation_id: "w1" } } });
  assert.strictEqual(wf.actor.type, "user");
  const pa = await attrib.resolve({ authType: "unknown", authId: "pa", before: {}, after: { x: 1 }, tenantAgencyId: "A" });
  assert.deepStrictEqual([pa.actor.type, pa.actor.impersonated], ["platform_admin", true]);
  assert.strictEqual(isClientWrite("service_account"), false);
});

test("attribution: workflows, bulk actions, API keys, system jobs, public forms; unnamed server deletes are skipped", async () => {
  const attrib = createAttribution({ db: attributionDb() });
  const srv = { authType: "service_account", authId: "fn@x.iam" };
  const wf = await attrib.resolve({ ...srv, before: { automation_meta: { write_id: "a" } }, after: { automation_meta: { write_id: "b", automation_id: "w1", last_run_id: "r9" } } });
  assert.deepStrictEqual([wf.actor.type, wf.actor.name, wf.actor.label, wf.links.workflow_id, wf.links.workflow_run_id], ["workflow", "445997cc New lead nurture", "Workflow", "w1", "r9"]);
  const bulk = await attrib.resolve({ ...srv, before: {}, after: model.stampFields({ type: "user", id: "u1", name: "T", source: "bulk_action", ref: "b7" }) });
  assert.deepStrictEqual([bulk.actor.id, bulk.actor.name, bulk.actor.label, bulk.links.bulk_action_id], ["u1", "Tuhin Das", "Bulk Action", "b7"]);
  const api = await attrib.resolve({ ...srv, before: {}, after: model.stampFields({ type: "api_key", id: "k1", name: "Zapier", source: "api", ref: "k1" }) });
  assert.deepStrictEqual([api.actor.type, api.actor.name, api.actor.label, api.links.api_key_id], ["api_key", "Zapier", "API Key", "k1"]);
  const sys = await attrib.resolve({ ...srv, before: { a: 1 }, after: { a: 2 } });
  assert.deepStrictEqual([sys.actor.type, sys.actor.label, model.actorKey(sys.actor)], ["system", "System", "system:system"]);
  const form = await attrib.resolve({ ...srv, before: null, after: { created_via: "form", first_name: "x" } });
  assert.deepStrictEqual([form.actor.type, form.actor.name], ["public", "Form submission"]);
  // a stale stamp from an earlier bulk action does not name that person for a later server write
  const stale = model.stampFields({ type: "user", id: "u1", source: "bulk_action", ref: "b7" });
  assert.strictEqual((await attrib.resolve({ ...srv, before: { ...stale, a: 1 }, after: { ...stale, a: 2 } })).actor.type, "system");
  assert.strictEqual(await attrib.resolve({ ...srv, before: { a: 1 }, after: null }), null);
  // where the rules do not check browser stamps (workflows), a web stamp without an auth context proves nothing
  const webStamp = model.stampFields({ type: "user", id: "u1", source: "web" });
  assert.strictEqual((await attrib.resolve({ before: {}, after: webStamp })).actor.id, "u1", "checked collections: the emulator fallback");
  assert.strictEqual((await attrib.resolve({ before: {}, after: webStamp, browserStamps: false })).actor.type, "system");
  assert.strictEqual(records.COLLECTIONS.Automation.browserStamps, false);
});

// -------------------------------------------------------------------------------------------- trigger handler --

test("handleRecordWrite: entries with tenant, agency, actor, changes and links; one per event; edits folded", async () => {
  const db = attributionDb();
  const attrib = createAttribution({ db });
  const before = { first_name: "Nick", last_name: "Gardner", tags: [], sub_account_id: "S1" };
  const after = { ...before, tags: ["vip"], automation_meta: { write_id: "w-2", automation_id: "w1" } };
  const ids = await wave.handleRecordWrite({ collection: "Contact", id: "rjoSPavu", before, after, authType: "service_account", eventId: "ev1", now: T0, dbx: db, attrib });
  assert.deepStrictEqual(ids, ["ev1_0"]);
  const e = db.store.get("AuditLog/ev1_0");
  assert.deepStrictEqual(
    [e.module, e.action, e.action_label, e.document_id, e.document_name, e.sub_account_id, e.agency_id, e.actor.type, e.actor_key, e.links.workflow_id],
    ["contacts", "contact.tag_added", "Tag Added", "rjoSPavu", "Nick Gardner", "S1", "A", "workflow", "workflow:w1", "w1"],
  );
  assert.ok(e.expires_at, "TTL field set");
  // the same event delivered twice keeps one entry
  await wave.handleRecordWrite({ collection: "Contact", id: "rjoSPavu", before, after, authType: "service_account", eventId: "ev1", now: T0, dbx: db, attrib });
  assert.strictEqual([...db.store.keys()].filter((k) => k.startsWith("AuditLog/")).length, 1);
  // workflow edits by one person within the window fold into one entry
  const wf = { name: "W", status: "draft", steps: [], sub_account_id: "S1" };
  for (let i = 1; i <= 3; i++) {
    await wave.handleRecordWrite({ collection: "Automation", id: "w1", before: { ...wf, steps: new Array(i - 1).fill({}) }, after: { ...wf, steps: new Array(i).fill({}) }, authType: "unknown", authId: "u1", eventId: `e${i}`, now: T0 + i * 1000, dbx: db, attrib });
  }
  const edits = [...db.store.entries()].filter(([k, v]) => k.startsWith("AuditLog/") && v.action === "workflow.edited");
  assert.strictEqual(edits.length, 1);
  assert.strictEqual(edits[0][1].changes[0].after, "3 steps");
  // orphans and bookkeeping-only writes: nothing
  assert.deepStrictEqual(await wave.handleRecordWrite({ collection: "Contact", id: "x", before: { a: 1 }, after: { a: 2 }, eventId: "o", dbx: db, attrib }), []);
  assert.deepStrictEqual(await wave.handleRecordWrite({ collection: "Contact", id: "x", before: { ...before, score: 1 }, after: { ...before, score: 2 }, eventId: "b", dbx: db, attrib }), []);
  // a server delete nobody is named for (sub-account purge) is not logged; a browser delete is
  assert.deepStrictEqual(await wave.handleRecordWrite({ collection: "Contact", id: "c9", before, after: null, authType: "service_account", eventId: "d1", dbx: db, attrib }), []);
  assert.deepStrictEqual(await wave.handleRecordWrite({ collection: "Contact", id: "c9", before, after: null, authType: "unknown", authId: "u1", eventId: "d2", dbx: db, attrib }), ["d2_0"]);
  assert.strictEqual(db.store.get("AuditLog/d2_0").action, "contact.deleted");
});

// ------------------------------------------------------------------------------------------------ writeAudit --

test("writeAudit: module, label, actor map, changes, request; request actor by default; agency from the sub-account", async () => {
  const d = buildAuditDoc({
    agencyId: "A", subAccountId: "S1", actor: { uid: "u1", token: { email: "o@x.com" }, profile: { display_name: "Owner", role: "agency_owner", agency_id: "A" } },
    action: "team.invite", changes: [{ field: "password", before: "a", after: "b" }, { field: "role", before: "viewer", after: "staff" }],
    request: { ip: "1.2.3.4", user_agent: "UA" }, links: { bulk_action_id: "b1", empty: "" },
  }, T0);
  assert.deepStrictEqual([d.module, d.action_label, d.category, d.actor.name, d.actor_key, d.actor_uid, d.actor_email], ["users", "User Invited", "team", "Owner", "user:u1", "u1", "o@x.com"]);
  assert.deepStrictEqual(d.changes.map((c) => [c.field, c.before, c.after]), [["password", "[hidden]", "[hidden]"], ["role", "viewer", "staff"]]);
  assert.deepStrictEqual(d.links, { bulk_action_id: "b1" });
  assert.strictEqual(d.request.ip, "1.2.3.4");
  assert.strictEqual(d.expires_at.getTime(), T0 + 365 * 24 * 3600 * 1000);

  const db = makeAgencyDb();
  db.store.set("SubAccount/S1", { agency_id: "A" });
  const id = await auditContext.runAs({ type: "api_key", id: "k1", name: "Zapier", source: "api" }, () => writeAudit({ subAccountId: "S1", action: "opportunity.deleted" }, { db, now: T0 }));
  const e = db.store.get(`AuditLog/${id}`);
  assert.deepStrictEqual([e.agency_id, e.actor.type, e.actor.name, e.module], ["A", "api_key", "Zapier", "opportunities"]);
  // ifAbsent keeps the first entry (one "Signed In" per sign-in)
  await writeAudit({ agencyId: "A", action: "auth.signed_in", summary: "first" }, { db, id: "signin_x", ifAbsent: true });
  await writeAudit({ agencyId: "A", action: "auth.signed_in", summary: "second" }, { db, id: "signin_x", ifAbsent: true });
  assert.strictEqual(db.store.get("AuditLog/signin_x").summary, "first");
});

// ----------------------------------------------------------------------------------------------------- query --

async function seedLog(db) {
  const mk = (i, extra) => writeAudit({ agencyId: "A", subAccountId: i % 4 === 0 ? "S2" : "S1", action: "contact.tag_added", documentId: `c${i}`, documentName: `Contact ${i}`, actor: { uid: i % 2 ? "u1" : "u2" }, ...extra }, { db, now: T0 - i * 60000, id: `e${String(i).padStart(2, "0")}` });
  for (let i = 0; i < 30; i++) {
    await mk(i, i % 3 === 0 ? { action: "workflow.published", actor: model.workflowActor("w1", "Flow") } : {});
  }
  // an entry written before modules existed
  db.store.set("AuditLog/legacy", { agency_id: "A", sub_account_id: "S1", action: "team.invite", category: "team", actor_uid: "u1", actor_email: "u1@x.com", target_id: "uX", summary: "Invited", created_at: new Date(T0 - 5 * 60000 - 1).toISOString() });
}

test("query: scope, module / action / actors / document id / date filters, pages without gaps, older entries readable", async () => {
  const db = makeAgencyDb();
  await seedLog(db);
  const q = createAuditLogQuery({ db });
  const S1 = { field: "sub_account_id", value: "S1" };
  const all = [];
  let cursor = null;
  do {
    const p = await q.list({ scope: S1, filters: {}, pageSize: 7, cursor });
    all.push(...p.items);
    cursor = p.nextCursor;
  } while (cursor);
  assert.strictEqual(all.length, 23); // 22 S1 entries + the legacy one
  assert.strictEqual(new Set(all.map((x) => x.id)).size, all.length);
  assert.ok(all.every((x, i) => i === 0 || all[i - 1].created_at >= x.created_at), "newest first");
  const legacy = all.find((x) => x.id === "legacy");
  assert.deepStrictEqual([legacy.module, legacy.action_label, legacy.document_id, legacy.actor_key], ["users", "User Invited", "uX", "user:u1"]);

  const wf = await q.list({ scope: S1, filters: normalizeFilters({ module: "workflows" }) });
  assert.ok(wf.items.length > 0 && wf.items.every((x) => x.action === "workflow.published" && x.actor.label === "Workflow"));
  const act = await q.list({ scope: S1, filters: normalizeFilters({ action: "contact.tag_added", actors: ["user:u1"] }) });
  assert.ok(act.items.length > 0 && act.items.every((x) => x.action === "contact.tag_added" && x.actor_key === "user:u1"));
  const two = await q.list({ scope: S1, filters: normalizeFilters({ actors: ["user:u2", "workflow:w1"] }) });
  assert.ok(two.items.every((x) => ["user:u2", "workflow:w1"].includes(x.actor_key)));
  const doc = await q.list({ scope: S1, filters: normalizeFilters({ documentId: "c5" }) });
  assert.deepStrictEqual(doc.items.map((x) => x.document_id), ["c5"]);
  const range = await q.list({ scope: S1, filters: normalizeFilters({ from: new Date(T0 - 10 * 60000).toISOString(), to: new Date(T0 - 2 * 60000).toISOString() }) });
  assert.ok(range.items.length > 0 && range.items.every((x) => x.created_at >= new Date(T0 - 10 * 60000).toISOString() && x.created_at <= new Date(T0 - 2 * 60000).toISOString()));
  // the agency scope sees every sub-account; a cursor from another tenant is ignored
  assert.strictEqual((await q.list({ scope: { field: "agency_id", value: "A" }, filters: {}, pageSize: 100 })).items.length, 31); // every sub-account + the older entry
  const s2 = (await q.list({ scope: { field: "sub_account_id", value: "S2" }, filters: {}, pageSize: 1 })).items[0].id;
  assert.strictEqual((await q.list({ scope: S1, filters: {}, pageSize: 1, cursor: s2 })).items[0].id, "e01");
});

test("normalizeFilters: bad input is refused with a readable message", () => {
  assert.throws(() => normalizeFilters({ module: "nope" }), /Unknown module/);
  assert.throws(() => normalizeFilters({ from: "yesterday" }), /ISO date-time/);
  assert.throws(() => normalizeFilters({ from: "2026-11-21T00:00:00.000Z", to: "2026-11-01T00:00:00.000Z" }), /after the end/);
  assert.throws(() => normalizeFilters({ actors: Array.from({ length: 31 }, (_, i) => `user:${i}`) }), /at most 30/);
  assert.deepStrictEqual(normalizeFilters({ module: "all", action: "all", actors: ["bad", "user:u1"], documentId: "  x " }), { actors: ["user:u1"], documentId: "x" });
  assert.strictEqual(normalizeEntry("x", { action: "billing.adjustment", created_at: { toDate: () => new Date(T0) } }).created_at, new Date(T0).toISOString());
});

// ----------------------------------------------------------------------------------------------- permissions --

function guardDouble(profiles) {
  const deny = (msg) => Object.assign(new Error(msg), { code: "permission-denied" });
  const subs = { S1: { agency_id: "A" }, S3: { agency_id: "B" } };
  return {
    requireString: (v, n) => { if (typeof v !== "string" || !v) throw Object.assign(new Error(`${n} is required.`), { code: "invalid-argument" }); return v; },
    isAgencyDefaultKey: (k) => String(k).startsWith("agency_default"),
    isPlatformAdmin: (p) => p?.role === "platform_admin",
    async requireActiveUser(req) { const p = profiles[req.auth?.uid]; if (!p) throw deny("not signed in"); return { uid: req.auth.uid, profile: p }; },
    async requireSubAccountAdmin(req, acc) {
      const p = profiles[req.auth?.uid];
      const sub = subs[acc];
      const ok = p && sub && (p.role === "platform_admin" || (p.role === "agency_owner" && p.agency_id === sub.agency_id) || (p.role === "sub_account_admin" && (p.assigned_subaccounts || []).includes(acc)));
      if (!ok) throw deny("This action requires a sub-account admin.");
      return { uid: req.auth.uid, profile: p, accountId: acc, subAccount: sub };
    },
    async requireAgencyOwner(req, agencyId) {
      const p = profiles[req.auth?.uid];
      if (p?.role === "platform_admin" || (p?.role === "agency_owner" && p.agency_id === agencyId)) return { uid: req.auth.uid, profile: p };
      throw deny("This action requires the agency owner.");
    },
  };
}

test("who may read: sub-account admins and above; agency owners their agency (and its sub-accounts); platform admins all; staff never", async () => {
  const g = guardDouble({
    admin: { role: "sub_account_admin", agency_id: "A", assigned_subaccounts: ["S1"] },
    staff: { role: "staff", agency_id: "A", assigned_subaccounts: ["S1"] },
    ownerA: { role: "agency_owner", agency_id: "A" },
    ownerB: { role: "agency_owner", agency_id: "B" },
    pa: { role: "platform_admin" },
  });
  const db = makeAgencyDb();
  db.store.set("SubAccount/S1", { agency_id: "A" });
  db.store.set("SubAccount/S3", { agency_id: "B" });
  const as = (uid) => ({ auth: { uid } });
  const sub = (uid, acc = "S1") => wave.resolveScope(as(uid), { scope: "sub_account", accountId: acc }, g, db);
  const agency = (uid, data = {}) => wave.resolveScope(as(uid), { scope: "agency", ...data }, g, db);
  assert.deepStrictEqual((await sub("admin")).scope, { field: "sub_account_id", value: "S1" });
  assert.deepStrictEqual((await sub("ownerA")).scope, { field: "sub_account_id", value: "S1" });
  assert.deepStrictEqual((await sub("pa", "S3")).scope, { field: "sub_account_id", value: "S3" });
  await assert.rejects(sub("staff"), (e) => e.code === "permission-denied");
  await assert.rejects(sub("ownerB"), (e) => e.code === "permission-denied");
  await assert.rejects(agency("admin"), (e) => e.code === "permission-denied");
  assert.deepStrictEqual((await agency("ownerA")).scope, { field: "agency_id", value: "A" });
  const narrowed = await agency("ownerA", { filters: { subAccountId: "S1" } });
  assert.deepStrictEqual([narrowed.scope, narrowed.listScope], [{ field: "sub_account_id", value: "S1" }, { field: "agency_id", value: "A" }]);
  await assert.rejects(agency("ownerA", { filters: { subAccountId: "S3" } }), (e) => e.code === "permission-denied");
  await assert.rejects(agency("ownerA", { agencyId: "B" }), (e) => e.code === "permission-denied");
  await assert.rejects(agency("ownerA", { agencyId: "platform" }), (e) => e.code === "permission-denied");
  assert.deepStrictEqual((await agency("pa", { agencyId: "B" })).scope, { field: "agency_id", value: "B" });
  assert.deepStrictEqual((await agency("pa", { agencyId: "platform" })).scope, { field: "agency_id", value: "platform" });
});

test("listActors: the sub-account's team, its workflows, and System / Public", async () => {
  const db = makeAgencyDb();
  db.store.set("Users/u1", { display_name: "Tuhin Das", email: "t@x.com", role: "staff", agency_id: "A", assigned_subaccounts: ["S1"] });
  db.store.set("Users/o1", { display_name: "Owner", role: "agency_owner", agency_id: "A" });
  db.store.set("Users/u9", { display_name: "Elsewhere", role: "staff", agency_id: "A", assigned_subaccounts: ["S2"] });
  db.store.set("Automation/w1", { name: "Welcome", sub_account_id: "S1" });
  db.store.set("Automation/w2", { name: "Gone", sub_account_id: "S1", deleted_at: "x" });
  const out = await wave.listActors({ scope: { field: "sub_account_id", value: "S1" }, agencyId: "A", subAccountId: "S1" }, db);
  assert.deepStrictEqual(out.map((a) => a.key), ["user:o1", "user:u1", "workflow:w1", "system:system", "public:public"]);
});

// ---------------------------------------------------------------------------------------------------- exports --

function fakeBucket() {
  const files = new Map();
  return {
    name: "bucket",
    files,
    file: (path) => ({
      async save(buf) { files.set(path, Buffer.from(buf).toString("utf8")); },
      async delete() { files.delete(path); },
      async getSignedUrl({ expires }) { return [`https://signed.example/${path}?exp=${expires}`]; },
      async setMetadata() {},
    }),
  };
}

test("exports: queued -> CSV of the filtered entries (safe cells, zone times) -> signed link; scoped to the log it came from", async () => {
  const db = makeAgencyDb();
  await seedLog(db);
  await writeAudit({ agencyId: "A", subAccountId: "S1", action: "contact.updated", documentId: "c99", documentName: "=HYPERLINK(\"x\")", changes: [{ field: "email", before: "a@x.com", after: "b@x.com" }] }, { db, now: T0 + 1000, id: "evil" });
  const bucket = fakeBucket();
  let now = T0 + 5000;
  const exp = createAuditExports({ db, bucket, query: createAuditLogQuery({ db }), clock: () => now, moduleLabel: (m) => model.MODULE_LABEL[m] });
  const scope = { field: "sub_account_id", value: "S1" };
  const job = await exp.create({ scope, filters: normalizeFilters({ module: "contacts" }), timeZone: "Asia/Kolkata", createdBy: { uid: "u1", name: "Tuhin", email: "t@x.com" }, agencyId: "A", subAccountId: "S1" });
  assert.strictEqual(job.status, "queued");
  const out = await exp.process(job.id);
  assert.ok(out.rows > 0);
  assert.deepStrictEqual(await exp.process(job.id), { skipped: true }, "taken once");
  const [listed] = await exp.list(scope);
  assert.deepStrictEqual([listed.status, listed.row_count, listed.created_by.name], ["ready", out.rows, "Tuhin"]);
  const csv = bucket.files.get(`audit-exports/S1/${job.id}.csv`);
  const lines = csv.slice(1).trim().split("\r\n");
  assert.match(lines[0], /^Date & Time,Time \(UTC\),Name,Document ID,Module,Action,Done By/);
  assert.strictEqual(lines.length, out.rows + 1);
  assert.ok(lines.slice(1).every((l) => l.includes(",Contacts,")), "only the filtered module");
  assert.ok(csv.includes(`"'=HYPERLINK(""x"")"`), "formula-looking cells are neutralised");
  assert.ok(csv.includes("Email: a@x.com -> b@x.com"));
  assert.ok(csv.includes("at 8:48 PM IST"), "times in the requested zone");
  const link = await exp.download(scope, job.id);
  assert.match(link.url, /^https:\/\/signed\.example\/audit-exports\/S1\//);
  await assert.rejects(exp.download({ field: "sub_account_id", value: "S2" }, job.id), (e) => e.code === "not-found");
  // after FILE_DAYS the file is gone and the export says so
  now += 8 * 24 * 3600 * 1000;
  assert.strictEqual((await exp.list(scope))[0].status, "expired");
  await assert.rejects(exp.download(scope, job.id), /expired/);
  assert.strictEqual(await exp.cleanupScope("sub_account_id:S1"), 1);
  assert.strictEqual(bucket.files.size, 0);
  // the agency page with one sub-account picked: built from that sub-account's log, listed on the agency's Exports tab
  const narrowed = await exp.create({ scope, listScope: { field: "agency_id", value: "A" }, filters: {}, createdBy: { uid: "o1" } });
  await exp.process(narrowed.id);
  assert.deepStrictEqual((await exp.list({ field: "agency_id", value: "A" })).map((e) => e.id), [narrowed.id]);
  assert.ok(!(await exp.list(scope)).some((e) => e.id === narrowed.id));
  assert.ok(bucket.files.get(`audit-exports/S1/${narrowed.id}.csv`).split("\r\n").length > 20, "rows from S1");
});

test("csv helpers", () => {
  assert.strictEqual(csvCell("a,b"), "\"a,b\"");
  assert.strictEqual(csvCell("+1 555"), "'+1 555");
  assert.strictEqual(csvCell(null), "");
  assert.strictEqual(formatWhen(new Date(T0).toISOString(), "Asia/Kolkata"), "Nov 21, 2026 at 8:48 PM IST");
});

test("integrations: sub-account, agency and platform credential keys land in the right log; credential checks do not", async () => {
  const { integrationTarget, integrationChanged } = require("../src/audit/events");
  assert.deepStrictEqual(integrationTarget("S1"), { agencyId: null, subAccountId: "S1" });
  assert.deepStrictEqual(integrationTarget("agency_default:A"), { agencyId: "A", subAccountId: null });
  assert.deepStrictEqual(integrationTarget("agency_default"), { agencyId: "platform", subAccountId: null });
  assert.strictEqual(integrationTarget("validate"), null);
  assert.strictEqual(await integrationChanged({ accountId: "validate", action: "integration.connected", name: "Twilio" }), null);
  assert.strictEqual(buildAuditDoc({ subAccountId: "S1", action: "integration.disconnected" }, T0).module, "integrations");
});

test("merged modules: Social Planner / bulk drip actions are catalogued; invite-link clients, media imports and deal copies", async () => {
  for (const a of ["social.account_connected", "social.account_disconnected", "social.csv_import", "social.invite_created", "social.invite_revoked"]) {
    assert.strictEqual(model.moduleForAction(a), "social", a);
    assert.notStrictEqual(model.actionLabel(a), model.titleCase(a.split(".")[1]), `${a} has a catalog label`);
  }
  assert.deepStrictEqual(["bulk_action.paused", "bulk_action.resumed", "bulk_action.schedule_updated", "bulk_action.run_now"].map(model.moduleForAction), ["bulk_actions", "bulk_actions", "bulk_actions", "bulk_actions"]);
  assert.strictEqual(model.actionLabel("platform.social_app_saved"), "Social App Settings Saved");
  // a client using a connect invite link (no login): a public actor named by the invite, not "System" or a uid
  const inv = buildAuditDoc({ agencyId: "A", subAccountId: "S1", actor: { uid: null, email: "client@x.com (invite)" }, action: "social.account_connected" }, T0);
  assert.deepStrictEqual([inv.actor.type, inv.actor.name, inv.actor_key, inv.module], ["public", "client@x.com (invite)", "public:public", "social"]);
  assert.strictEqual(buildAuditDoc({ agencyId: "A", actor: { uid: "u9" }, action: "team.invite" }, T0).actor.name, "Team member", "never the raw uid");
  // Media Storage imports (server writes carrying uploaded_by) name the person who imported
  const attrib = createAttribution({ db: attributionDb() });
  const media = await attrib.resolve({ authType: "service_account", before: null, after: { name: "logo.png", uploaded_by: "u1", source: "drive" } });
  assert.deepStrictEqual([media.actor.type, media.actor.name], ["user", "Tuhin Das"]);
  // the opportunity columns / contact copies the deal sync keeps in step are not changes anyone made
  const c = { first_name: "A", sub_account_id: "S1" };
  assert.deepStrictEqual(records.contactEntries("c1", c, { ...c, opportunity_value: 500, opportunity_stage: "Won", pipeline: "Sales" }), []);
  const d = { title: "D", sub_account_id: "S1", contact_id: "c1" };
  assert.deepStrictEqual(records.dealEntries("d1", d, { ...d, contact_name: "New Name", contact_email: "n@x.com", contact_deleted: true }), []);
});

test("backfill script: older entries get module, label, document id, actor key and a TTL; new ones are left alone", () => {
  const { upgradeFields } = require("../scripts/backfillAuditLog");
  const up = upgradeFields({ action: "team.invite", actor_uid: "u1", actor_email: "jo@x.com", target_id: "uX", created_at: new Date(T0).toISOString() });
  assert.deepStrictEqual([up.module, up.action_label, up.document_id, up.actor_key, up.actor_type, up.actor.name], ["users", "User Invited", "uX", "user:u1", "user", "jo"]);
  assert.strictEqual(up.expires_at.getTime(), T0 + 365 * 24 * 3600 * 1000);
  assert.strictEqual(upgradeFields({ action: "x.y", module: "settings" }), null);
  assert.strictEqual(upgradeFields({ action: "billing.adjustment" }).actor_key, "system:system");
});
