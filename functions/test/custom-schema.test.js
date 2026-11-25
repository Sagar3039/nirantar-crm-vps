// Run with: cd functions && node --test test/custom-schema.test.js
// No duplicate custom fields / custom values / custom field folders: customSchema (src/customSchema), snapshot deploys,
// and the read-only report of duplicates that already exist (scripts/reportDuplicateCustomFields.js).
const test = require("node:test");
const assert = require("node:assert");
const { makeDb } = require("./helpers/memoryDb");
const { stub } = require("./helpers/fakeFirestore");

const db = makeDb();
stub("../src/lib/admin.js", { db, admin: {} });

const { createCustomSchemaService, SchemaError } = require("../src/customSchema/service");
const { DEFAULT_FIELDS, DEFAULT_FOLDERS } = require("../src/customSchema/defaults");
const { handleCustomSchema } = require("../src/customSchema/api");
const { createSnapshotsService } = require("../src/snapshots");
const { _resetPlatformConfigCache } = require("../src/agency/platform");
const report = require("../scripts/reportDuplicateCustomFields");

const svc = createCustomSchemaService({ db, clock: () => Date.UTC(2026, 10, 25) });
const all = (coll, acc = "s1") => [...db.store].filter(([k, v]) => k.startsWith(`${coll}/`) && v.sub_account_id === acc).map(([k, v]) => ({ id: k.split("/")[1], ...v }));
const refused = (code, re) => (err) => {
  assert.ok(err instanceof SchemaError || err.name === "Error" || err.code, String(err));
  assert.strictEqual(err.code, code, err.message);
  if (re) assert.match(err.message, re);
  return true;
};
const field = (name, extra = {}) => ({ field_name: name, object_type: "Contact", folder: "", field_type: "text", options: [], ...extra });
const addField = (name, extra = {}, acc = "s1") => svc.saveField({ accountId: acc, input: field(name, extra) });
const editField = (id, name, extra = {}) => svc.saveField({ accountId: "s1", id, input: field(name, extra) });
const reset = () => { db.store.clear(); db.writes.length = 0; _resetPlatformConfigCache(); };

// ------------------------------------------------------------------------------------------------ fields ----

test("a custom field is created once per name, however it is spelled", async () => {
  reset();
  const made = await addField("  Lead   Budget ", { folder: "Additional Info", field_type: "dropdown", options: [" 10k ", "", { value: "50k" }] });
  assert.deepStrictEqual(db.store.get(`CustomField/${made.id}`), {
    field_name: "Lead Budget", object_type: "Contact", folder: "Additional Info", field_type: "dropdown", options: ["10k", { value: "50k" }],
    unique_key: "{{contact.lead_budget}}", sub_account_id: "s1", created_date: "2026-11-25T00:00:00.000Z",
  });
  for (const name of ["Lead Budget", "lead budget", "LEAD_BUDGET", "lead-budget", " Lead  Budget​"]) {
    await assert.rejects(addField(name), refused("already-exists", /A custom field named “Lead Budget” already exists in Contact › Additional Info\./), name);
  }
  // the same key with another spelling of the name
  await assert.rejects(addField("Lead Budget?"), refused("already-exists", /The key \{\{contact\.lead_budget\}\} is already used by the custom field “Lead Budget”/));
  // another object, another sub-account: fine
  assert.strictEqual((await addField("Lead Budget", { object_type: "Opportunity" })).unique_key, "{{opportunity.lead_budget}}");
  assert.strictEqual((await addField("Lead Budget", {}, "s2")).unique_key, "{{contact.lead_budget}}");
  assert.strictEqual(all("CustomField").length, 2);
  const err = await addField("lead budget").catch((e) => e);
  assert.deepStrictEqual(err.details, { field: "name", reason: "duplicate_name", existing: { id: made.id, name: "Lead Budget", folder: "Additional Info", object: "Contact" } });
});

test("missing object means Contact; older records under name / field_key count", async () => {
  reset();
  db.store.set("CustomField/old1", { name: "Pet name", sub_account_id: "s1" });
  db.store.set("CustomField/old2", { field_name: "Renamed long ago", field_key: "contact.shoe_size", object_type: "contact", sub_account_id: "s1" });
  db.store.set("CustomField/gone", { field_name: "Deleted one", deleted_at: "2026-01-01", sub_account_id: "s1" });
  await assert.rejects(addField("Pet Name"), refused("already-exists", /“Pet name” already exists in Contact/));
  await assert.rejects(addField("Shoe size"), refused("already-exists", /\{\{contact\.shoe_size\}\} is already used by the custom field “Renamed long ago”/));
  await addField("Deleted one");
});

test("a standard field's name or key can't be taken; seeded copies stay editable", async () => {
  reset();
  for (const name of ["Email", "e-mail", "First Name", "first_name", "Phone", "Company", "Tags", "Date of birth", "ID"]) {
    await assert.rejects(addField(name), refused("already-exists", /standard Contact field/), name);
  }
  await assert.rejects(addField("Deal Value", { object_type: "Opportunity" }), refused("already-exists", /standard Opportunity field “Value”/));
  await assert.rejects(addField("Industry", { object_type: "Business" }), refused("already-exists", /standard Business field/));
  await addField("Industry"); // not a standard contact field
  await addField("Email", { object_type: "Opportunity" });

  db.store.set("CustomField/seed", { field_name: "Email", field_type: "text", folder: "Contact", object_type: "Contact", unique_key: "{{contact.email}}", sub_account_id: "s1" });
  const saved = await editField("seed", "Email", { folder: "General Info" });
  assert.strictEqual(saved.folder, "General Info");
  assert.strictEqual(saved.unique_key, undefined, "its key is left alone");
  await editField("seed", "Work inbox");
  assert.strictEqual(db.store.get("CustomField/seed").unique_key, "{{contact.work_inbox}}");
  await assert.rejects(editField("seed", "Phone"), refused("already-exists", /“Phone” is a standard Contact field/), "renaming to one is refused too");
});

test("renaming to a duplicate is refused; a record never clashes with itself", async () => {
  reset();
  const a = await addField("Budget");
  const b = await addField("Timeline");
  await assert.rejects(editField(b.id, "budget"), refused("already-exists", /“Budget”/));
  assert.strictEqual(db.store.get(`CustomField/${b.id}`).field_name, "Timeline");
  await editField(a.id, "Budget", { field_type: "number" });
  await editField(a.id, "BUDGET");
  assert.strictEqual(db.store.get(`CustomField/${a.id}`).field_name, "BUDGET");
  assert.strictEqual(db.store.get(`CustomField/${a.id}`).unique_key, "{{contact.budget}}");
  await editField(a.id, "Budget!");
  // moving to an object that has the name
  const c = await addField("Budget", { object_type: "Opportunity" });
  await assert.rejects(editField(c.id, "Timeline", { object_type: "Contact" }), refused("already-exists", /“Timeline”/));
  // deleted -> the name is free again
  await db.collection("CustomField").doc(a.id).delete();
  await addField("Budget");
  await assert.rejects(editField("nope", "X"), refused("not-found"));
  await assert.rejects(svc.saveField({ accountId: "s2", id: b.id, input: field("Timeline") }), refused("not-found"), "another sub-account's record");
});

test("records that were duplicates before stay editable (other properties), and can be renamed apart", async () => {
  reset();
  db.store.set("CustomField/d1", { field_name: "Budget", unique_key: "{{contact.budget}}", object_type: "Contact", sub_account_id: "s1" });
  db.store.set("CustomField/d2", { field_name: "budget ", unique_key: "{{contact.budget}}", object_type: "Contact", sub_account_id: "s1" });
  db.store.set("CustomField/d3", { field_name: "budget", object_type: "contact", sub_account_id: "s1" });
  await editField("d2", "budget", { folder: "Money", options: ["x"] });
  assert.strictEqual(db.store.get("CustomField/d2").folder, "Money");
  await editField("d3", "budget", { folder: "Money" });
  assert.strictEqual(db.store.get("CustomField/d3").unique_key, "{{contact.budget}}", "an older field without a key still gets one");
  await editField("d2", "Budget (old)");
  await assert.rejects(editField("d2", "Budget"), refused("already-exists"));
  db.store.set("CustomValue/v1", { name: "Address", value: "A", sub_account_id: "s1" });
  db.store.set("CustomValue/v2", { name: "address", value: "B", sub_account_id: "s1" });
  await svc.saveValue({ accountId: "s1", id: "v2", input: { name: "address", value: "C", folder: "" } });
  assert.strictEqual(db.store.get("CustomValue/v2").value, "C");
  assert.strictEqual(db.store.get("CustomValue/v2").unique_key, undefined, "no key is added: it would change which duplicate a merge tag shows");
  assert.strictEqual(all("CustomField").length + all("CustomValue").length, 5, "nothing is ever deleted");
});

test("names a key can't be made from still get their own key", async () => {
  reset();
  const a = await addField("बजट");
  const b = await addField("समय");
  assert.match(a.unique_key, /^\{\{contact\.field_[a-z0-9]+\}\}$/);
  assert.notStrictEqual(a.unique_key, b.unique_key);
  await assert.rejects(addField("बजट "), refused("already-exists"));
  db.store.set("CustomValue/old", { name: "पता", value: "x", sub_account_id: "s1" }); // stored before: no key of its own
  await svc.saveValue({ accountId: "s1", input: { name: "समय", value: "" } });
  await svc.saveValue({ accountId: "s1", id: "old", input: { name: "पता", value: "y" } });
  assert.match(db.store.get("CustomValue/old").unique_key, /^\{\{custom_values\.value_[a-z0-9]+\}\}$/);
  await assert.rejects(addField("  _-  "), refused("invalid-argument", /Field name is required/));
  await assert.rejects(addField("x".repeat(121)), refused("invalid-argument", /at most 120/));
  await assert.rejects(addField("X", { object_type: "Invoice" }), refused("invalid-argument"));
});

test("two at the same time: one record, the other is told it exists", async () => {
  reset();
  const results = await Promise.allSettled([addField("Budget"), addField("BUDGET"), addField("budget ")]);
  assert.strictEqual(results.filter((r) => r.status === "fulfilled").length, 1);
  for (const r of results.filter((x) => x.status === "rejected")) assert.strictEqual(r.reason.code, "already-exists");
  assert.strictEqual(all("CustomField").length, 1);
  // a create racing a rename to the same name
  const other = await addField("Timeline");
  const race = await Promise.allSettled([addField("Region"), editField(other.id, "region")]);
  assert.strictEqual(race.filter((r) => r.status === "fulfilled").length, 1);
  assert.strictEqual(all("CustomField").filter((f) => f.field_name.toLowerCase() === "region").length, 1);
  assert.ok(db.store.get("CustomSchemaLock/s1").seq >= 3);
  // different names at once: nobody is refused
  await Promise.all(["A1", "A2", "A3"].map((n) => addField(n)));
});

// -------------------------------------------------------------------------------------- values and folders ----

test("custom values: unique name and key per sub-account", async () => {
  reset();
  const v = await svc.saveValue({ accountId: "s1", input: { name: " Support  email", value: "a@x.com", folder: "Company info" } });
  assert.strictEqual(v.name, "Support email");
  assert.strictEqual(v.unique_key, "{{custom_values.support_email}}");
  await assert.rejects(svc.saveValue({ accountId: "s1", input: { name: "support_email" } }), refused("already-exists", /A custom value named “Support email” already exists in Company info\./));
  await assert.rejects(svc.saveValue({ accountId: "s1", input: { name: "Support email." } }), refused("already-exists", /The key \{\{custom_values\.support_email\}\}/));
  await svc.saveValue({ accountId: "s2", input: { name: "Support email" } });
  await svc.saveValue({ accountId: "s1", input: { name: "Email" } }); // no standard names for values
  await svc.saveValue({ accountId: "s1", id: v.id, input: { name: "Support Email", value: 5 } });
  assert.deepStrictEqual([db.store.get(`CustomValue/${v.id}`).value, db.store.get(`CustomValue/${v.id}`).name], ["5", "Support Email"]);
  await assert.rejects(svc.saveValue({ accountId: "s1", id: v.id, input: { name: "EMAIL" } }), refused("already-exists"));
  const both = await Promise.allSettled([svc.saveValue({ accountId: "s1", input: { name: "Hours" } }), svc.saveValue({ accountId: "s1", input: { name: "hours" } })]);
  assert.strictEqual(both.filter((r) => r.status === "fulfilled").length, 1);
});

test("custom field folders: unique per object; workflow folders don't count", async () => {
  reset();
  db.store.set("Folder/wf", { name: "Onboarding", folder_type: "workflow", sub_account_id: "s1" });
  const f = await svc.saveFolder({ accountId: "s1", input: { name: "Onboarding", object_type: "Contact" } });
  await assert.rejects(svc.saveFolder({ accountId: "s1", input: { name: "on-boarding" } }).then(() => svc.saveFolder({ accountId: "s1", input: { name: "ONBOARDING" } })), refused("already-exists", /A folder named “Onboarding” already exists in Contact\./));
  await svc.saveFolder({ accountId: "s1", input: { name: "Onboarding", object_type: "Business" } });
  await svc.saveFolder({ accountId: "s1", id: f.id, input: { name: "onboarding", object_type: "Contact" } });
  await assert.rejects(svc.saveFolder({ accountId: "s1", id: "wf", input: { name: "x" } }), refused("not-found"), "a workflow folder is not edited here");
});

// ----------------------------------------------------------------------------------------------- defaults ----

test("default fields: only in a sub-account without fields, once, even from two tabs", async () => {
  reset();
  db.store.set("Folder/wf", { name: "Contact", folder_type: "workflow", sub_account_id: "s1" });
  const [a, b] = await Promise.all([svc.seedDefaults({ accountId: "s1" }), svc.seedDefaults({ accountId: "s1" })]);
  assert.strictEqual(a.fields + b.fields, DEFAULT_FIELDS.length);
  assert.strictEqual(a.folders + b.folders, DEFAULT_FOLDERS.length);
  assert.strictEqual(all("CustomField").length, DEFAULT_FIELDS.length);
  assert.strictEqual(all("CustomField").find((f) => f.field_name === "Email").unique_key, "{{contact.email}}");
  assert.strictEqual(report.duplicatesByAccount(all("CustomField"), { kind: "field", nameOf: (d) => d.field_name, keyOf: () => "" }).size, 0);
  assert.deepStrictEqual(await svc.seedDefaults({ accountId: "s1" }), { fields: 0, folders: 0 });
  // an account with any field was set up before
  await addField("Budget", {}, "s2");
  assert.deepStrictEqual(await svc.seedDefaults({ accountId: "s2", folders: false }), { fields: 0, folders: 0 });
  // folders alone come back only when there is no folder of any kind
  for (const f of all("Folder")) if (!f.folder_type) db.store.delete(`Folder/${f.id}`);
  assert.deepStrictEqual(await svc.seedDefaults({ accountId: "s1" }), { fields: 0, folders: 0 });
  db.store.delete("Folder/wf");
  assert.deepStrictEqual(await svc.seedDefaults({ accountId: "s1" }), { fields: 0, folders: DEFAULT_FOLDERS.length });
});

// ------------------------------------------------------------------------------------------------ callable ----

const call = (uid, data) => handleCustomSchema({ auth: { uid, token: { email: `${uid}@x.test` } }, data: { accountId: "s1", ...data } });
function seedPeople() {
  reset();
  db.store.set("SubAccount/s1", { name: "One", agency_id: "A" });
  db.store.set("SubAccount/s3", { name: "Other agency", agency_id: "B" });
  const staff = (permissions) => ({ status: "active", agency_id: "A", role: "staff", assigned_subaccounts: ["s1"], subaccount_access: { s1: { role: "staff", permissions } } });
  db.store.set("Users/owner", { status: "active", agency_id: "A", role: "agency_owner" });
  db.store.set("Users/ownerB", { status: "active", agency_id: "B", role: "agency_owner" });
  db.store.set("Users/admin", { status: "active", agency_id: "A", role: "sub_account_admin", assigned_subaccounts: ["s1"], first_name: "Ada" });
  db.store.set("Users/tools", staff({ account_tools: { enabled: true, custom_fields: true } }));
  db.store.set("Users/toolsOff", staff({ account_tools: { enabled: true, custom_fields: false } }));
  db.store.set("Users/plain", staff({ contacts: { enabled: true } }));
  db.store.set("Users/noContacts", staff({ contacts: { enabled: true, create: false }, account_tools: { enabled: true, custom_fields: true } }));
  db.store.set("Users/viewer", { status: "active", agency_id: "A", role: "viewer", assigned_subaccounts: ["s1"] });
  db.store.set("Users/pa", { status: "active", role: "platform_admin" });
}

test("callable: the same people as firestore.rules, per kind", async () => {
  seedPeople();
  let n = 0;
  const can = async (uid, action) => {
    n += 1;
    const data = action === "save_field" ? field(`F ${n}x`) : action === "save_value" ? { name: `V ${n}x` } : { name: `D ${n}x`, object_type: "Contact" };
    try { await call(uid, { action, data }); return true; } catch (err) { assert.strictEqual(err.code, "permission-denied", `${uid} ${action}: ${err.message}`); return false; }
  };
  const matrix = {};
  for (const uid of ["owner", "admin", "tools", "toolsOff", "plain", "noContacts", "viewer", "ownerB", "pa"]) {
    matrix[uid] = [await can(uid, "save_field"), await can(uid, "save_value"), await can(uid, "save_folder")].map(Number).join("");
  }
  assert.deepStrictEqual(matrix, { owner: "111", admin: "111", tools: "110", toolsOff: "000", plain: "010", noContacts: "100", viewer: "000", ownerB: "000", pa: "111" });
  await assert.rejects(handleCustomSchema({ auth: null, data: {} , }), refused("invalid-argument"));
  await assert.rejects(handleCustomSchema({ auth: null, data: { accountId: "s1", action: "save_field" } }), refused("unauthenticated"));
  await assert.rejects(call("admin", { action: "toString" }), refused("invalid-argument"));
  await assert.rejects(call("admin", { action: "save_field", id: "a/b", data: field("X") }), refused("invalid-argument"));
});

test("callable: a duplicate is already-exists with the sentence and the record in the way; writes are stamped", async () => {
  seedPeople();
  const { record } = await call("admin", { action: "save_field", data: field("Budget", { folder: "Additional Info" }), source: "mobile" });
  const stored = db.store.get(`CustomField/${record.id}`);
  assert.deepStrictEqual([stored.updated_by, stored.updated_by_source, stored.updated_by_name], ["admin", "mobile", "Ada"]);
  const err = await call("tools", { action: "save_field", data: field("budget") }).catch((e) => e);
  assert.strictEqual(err.code, "already-exists");
  assert.strictEqual(err.message, "A custom field named “Budget” already exists in Contact › Additional Info.");
  assert.strictEqual(err.details.existing.id, record.id);
  const edit = await call("tools", { action: "save_field", id: record.id, data: field("Budget", { folder: "Money" }) });
  assert.strictEqual(edit.record.folder, "Money");
  assert.strictEqual((await call("admin", { action: "seed_defaults" })).fields, 0);
});

test("callable: seeding folders needs an admin; nothing is written while locked or in maintenance", async () => {
  seedPeople();
  assert.deepStrictEqual(await call("tools", { action: "seed_defaults" }), { fields: DEFAULT_FIELDS.length, folders: 0 });
  db.store.set("TenantLock/s1", { reason: "paused" });
  await assert.rejects(call("admin", { action: "save_value", data: { name: "A" } }), refused("permission-denied", /paused or locked/));
  await call("owner", { action: "save_value", data: { name: "A" } });
  db.store.set("TenantLock/s1__all", { reason: "agency" });
  await assert.rejects(call("owner", { action: "save_value", data: { name: "B" } }), refused("permission-denied", /paused or locked/));
  await call("pa", { action: "save_value", data: { name: "B" } });
  db.store.delete("TenantLock/s1");
  db.store.delete("TenantLock/s1__all");
  db.store.set("SystemSettings/platform_config", { maintenanceMode: true });
  _resetPlatformConfigCache();
  await assert.rejects(call("admin", { action: "save_value", data: { name: "C" } }), refused("unavailable"));
  await call("pa", { action: "save_value", data: { name: "C" } });
});

// ----------------------------------------------------------------------------------------------- snapshots ----

function seedSnapshot() {
  reset();
  db.store.set("Agency/A", { name: "Agency" });
  db.store.set("SubAccount/src", { name: "Source", agency_id: "A" });
  db.store.set("SubAccount/tgt", { name: "Target", agency_id: "A" });
  db.store.set("CustomField/f1", { field_name: "Budget", object_type: "Contact", unique_key: "{{contact.budget}}", field_type: "number", sub_account_id: "src" });
  db.store.set("CustomField/f2", { field_name: "Source", object_type: "Opportunity", unique_key: "{{opportunity.source}}", sub_account_id: "src" });
  db.store.set("CustomField/f3", { field_name: "Email", object_type: "Contact", unique_key: "{{contact.email}}", sub_account_id: "src" });
  db.store.set("CustomField/f4", { field_name: "Amount", object_type: "Contact", unique_key: "{{contact.budget_2}}", sub_account_id: "src" });
  db.store.set("CustomValue/v1", { name: "Support email", value: "src@x.com", sub_account_id: "src" });
  db.store.set("Folder/d1", { name: "Money", object_type: "Contact", sub_account_id: "src" });
  db.store.set("Folder/d2", { name: "Money", folder_type: "workflow", sub_account_id: "src" });
  db.store.set("Automation/w1", { name: "W", folder_id: "d2", steps: [{ id: "a", type: "update_contact_field", config: { field: "custom_fields.f1" } }], triggers: [], sub_account_id: "src" });
  // the target already has these, spelled differently
  db.store.set("CustomField/t1", { field_name: "budget ", object_type: "Contact", unique_key: "{{contact.budget}}", sub_account_id: "tgt" });
  db.store.set("CustomField/t2", { field_name: "Source", object_type: "Contact", sub_account_id: "tgt" });
  db.store.set("CustomField/t4", { field_name: "Extra", object_type: "Contact", unique_key: "{{contact.budget_2}}", sub_account_id: "tgt" });
  db.store.set("CustomValue/tv", { name: "support_email", value: "tgt@x.com", sub_account_id: "tgt" });
  db.store.set("Folder/td", { name: "MONEY", sub_account_id: "tgt" });
  return createSnapshotsService({ db, billingService: null, clock: () => Date.UTC(2026, 10, 25), audit: async () => {} });
}

test("snapshot deploy: fields, values and field folders that exist are skipped, references point at them", async () => {
  const snaps = seedSnapshot();
  const snap = await snaps.createSnapshot("A", { name: "S", sourceSubAccountId: "src" }, "u1");
  const res = await snaps.deploySnapshot("A", snap.id, "tgt");
  assert.deepStrictEqual(res.results.custom_fields, { created: 2, overwritten: 0, skipped: 2 }, "Budget (by name) and Amount (by key) exist; Opportunity Source and Email are new");
  assert.deepStrictEqual(res.results.custom_values, { created: 0, overwritten: 0, skipped: 1 });
  assert.deepStrictEqual(res.results.folders, { created: 1, overwritten: 0, skipped: 1 }, "the workflow folder is not the field folder");
  assert.deepStrictEqual(all("CustomField", "tgt").map((f) => `${f.object_type} ${f.field_name}`).sort(), ["Contact Email", "Contact Extra", "Contact Source", "Contact budget ", "Opportunity Source"]);
  const [wf] = all("Automation", "tgt");
  assert.strictEqual(wf.steps[0].config.field, "custom_fields.t1");
  assert.strictEqual(db.store.get(`Folder/${wf.folder_id}`).folder_type, "workflow");
  // again: nothing new
  const again = await snaps.deploySnapshot("A", snap.id, "tgt");
  assert.strictEqual(again.results.custom_fields.created + again.results.custom_values.created + again.results.folders.created, 0);
});

test("snapshot deploy: what a teammate creates during the deploy is skipped, not duplicated", async () => {
  const snaps = seedSnapshot();
  const snap = await snaps.createSnapshot("A", { name: "S", sourceSubAccountId: "src" }, "u1");
  const original = db.collection;
  let done = false;
  // after the deploy read the existing fields, someone creates an Opportunity field called "source"
  db.collection = (name) => {
    const c = original(name);
    if (name !== "Pipeline" && name !== "EmailTemplate" && name !== "CustomValue") return c;
    return { ...c, where: (...a) => { if (!done) { done = true; db.store.set("CustomField/mate", { field_name: "source", object_type: "Opportunity", sub_account_id: "tgt" }); } return c.where(...a); } };
  };
  db.store.set("Automation/w1", { ...db.store.get("Automation/w1"), steps: [{ id: "a", config: { field: "custom_fields.f2" } }] });
  const snap2 = await snaps.createSnapshot("A", { name: "S2", sourceSubAccountId: "src" }, "u1");
  db.store.delete("CustomField/mate");
  done = false;
  let res;
  try { res = await snaps.deploySnapshot("A", snap2.id, "tgt"); } finally { db.collection = original; }
  assert.ok(done, "the teammate's field was created during the deploy");
  assert.strictEqual(res.results.custom_fields.created, 1, "only Email is new");
  assert.strictEqual(all("CustomField", "tgt").filter((f) => f.object_type === "Opportunity").length, 1);
  assert.strictEqual(all("Automation", "tgt")[0].steps[0].config.field, "custom_fields.mate");
  assert.ok(snap.id);
});

test("snapshot overwrite: the target's field is updated and never takes another field's name or key", async () => {
  const snaps = seedSnapshot();
  const snap = await snaps.createSnapshot("A", { name: "S", sourceSubAccountId: "src", includeComponents: ["custom_fields"] }, "u1");
  db.store.set("CustomField/t5", { field_name: "Amount", object_type: "Contact", unique_key: "{{contact.amount}}", sub_account_id: "tgt" });
  const res = await snaps.deploySnapshot("A", snap.id, "tgt", { onConflict: "overwrite" });
  assert.strictEqual(res.results.custom_fields.created, 2);
  assert.strictEqual(res.results.custom_fields.overwritten, 2);
  assert.strictEqual(db.store.get("CustomField/t1").field_type, "number");
  assert.strictEqual(db.store.get("CustomField/t5").unique_key, "{{contact.amount}}", "budget_2 belongs to Extra");
  assert.strictEqual(db.store.get("CustomValue/tv").value, "src@x.com");
  for (const kind of [["CustomField", "field"], ["CustomValue", "value"], ["Folder", "folder"]]) {
    assert.strictEqual(report.duplicatesByAccount(all(kind[0], "tgt"), { kind: kind[1], nameOf: (d) => d.field_name || d.name, keyOf: () => "" }).size, 0, kind[0]);
  }
});

// -------------------------------------------------------------------------------------------------- report ----

test("report of existing duplicates: per sub-account, by name or key, and read-only", async () => {
  reset();
  db.store.set("SubAccount/s1", { name: "Client One" });
  db.store.set("CustomField/a", { field_name: "Budget", unique_key: "{{contact.budget}}", folder: "Money", sub_account_id: "s1" });
  db.store.set("CustomField/b", { field_name: "budget", object_type: "Contact", sub_account_id: "s1" });
  db.store.set("CustomField/c", { field_name: "Spend", unique_key: "{{contact.budget}}", object_type: "contact", sub_account_id: "s1" });
  db.store.set("CustomField/d", { field_name: "Budget", object_type: "Opportunity", sub_account_id: "s1" });
  db.store.set("CustomField/e", { field_name: "Budget", sub_account_id: "s2" });
  db.store.set("CustomValue/v", { name: "Hours", sub_account_id: "s1" });
  db.store.set("CustomValue/w", { name: "hours ", sub_account_id: "s1" });
  db.store.set("Folder/x", { name: "Money", sub_account_id: "s1" });
  db.store.set("Folder/y", { name: "Money", folder_type: "workflow", sub_account_id: "s1" });
  const before = JSON.stringify([...db.store]);
  db.writes.length = 0;
  const r = await report.buildReport(db);
  assert.deepStrictEqual(r.totals, { field: 1, value: 1, folder: 0 });
  assert.deepStrictEqual(r.accounts.map((a) => [a.id, a.name]), [["s1", "Client One"]]);
  assert.deepStrictEqual(r.accounts[0].field[0].map((d) => d.id).sort(), ["a", "b", "c"]);
  const text = report.reportLines(r).join("\n");
  assert.match(text, /Client One {2}\[s1\]/);
  assert.match(text, /3 x Contact “Budget”/);
  assert.match(text, /a {2}“Budget” {2}\{\{contact\.budget\}\} {2}folder: Money/);
  assert.match(text, /Nothing was changed/);
  assert.strictEqual((await report.buildReport(db, { account: "s2" })).accounts.length, 0);
  assert.strictEqual(db.writes.length, 0);
  assert.strictEqual(JSON.stringify([...db.store]), before);
});
