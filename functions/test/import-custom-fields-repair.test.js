/**
 * One-off repair of contact custom field values written by CSV imports before the 2026-11-23 fix
 * (scripts/repairImportedCustomFields.js). Run with: cd functions && node --test test/import-custom-fields-repair.test.js
 */
const test = require("node:test");
const assert = require("node:assert");
const R = require("../scripts/repairImportedCustomFields");

const DOCS = [
  { id: "f1", field_name: "Industry", field_type: "text", object_type: "Contact", unique_key: "{{contact.industry}}" },
  { id: "2ex", field_name: "Experience", field_type: "text", object_type: "Contact", unique_key: "{{contact.experience}}" },
  { id: "9size", field_name: "Company Size", field_type: "number", object_type: "Contact", unique_key: "{{contact.company_size}}" },
  { id: "anniv", field_name: "Anniversary", field_type: "date", object_type: "Contact", unique_key: "{{contact.anniversary}}" },
  { id: "vip", field_name: "VIP", field_type: "checkbox", object_type: "Contact", unique_key: "{{contact.vip}}" },
  { id: "tier", field_name: "Lead Tier", field_type: "dropdown", options: ["Gold", "Silver"], object_type: "Contact", unique_key: "{{contact.lead_tier}}" },
  { id: "email-copy", field_name: "Email", field_type: "text", object_type: "Contact", unique_key: "{{contact.email}}" },
  { id: "deal", field_name: "Deal Value", field_type: "number", object_type: "Opportunity", unique_key: "{{opportunity.deal_value}}" },
];

let H;
test.before(async () => { H = await R.loadHelpers(); });

const plan = (contact, opts) => R.planContactRepair(contact, R.buildFieldIndex(DOCS, H), H, opts);
const sets = (p) => Object.fromEntries(p.changes.filter((c) => c.op === "set").map((c) => [c.path.join("."), c.value]));
const deletes = (p) => p.changes.filter((c) => c.op === "delete").map((c) => c.path.join("."));

test("only Contact custom fields that aren't a copy of a standard field are targets", () => {
  const index = R.buildFieldIndex(DOCS, H);
  assert.deepStrictEqual([...index.byId.keys()].sort(), ["2ex", "9size", "anniv", "f1", "tier", "vip"]);
});

test("old wizard top-level keys are copied into the matching custom field (typed); Opportunity keys are reported", () => {
  const contact = { id: "c1", created_source: "import", industry: "Dental", experience: "5 years", company_size: "1,200", deal_value: "5000", close_date: "2026-12-01", custom_fields: {} };
  const p = plan(contact);
  assert.deepStrictEqual(sets(p), { "custom_fields.f1": "Dental", "custom_fields.2ex": "5 years", "custom_fields.9size": 1200 });
  assert.deepStrictEqual(deletes(p), [], "nothing is deleted without --remove-moved / --remove-stray");
  assert.ok(p.notes.some((n) => n.includes('"deal_value"')) && p.notes.some((n) => n.includes('"close_date"')));
  assert.ok(!JSON.stringify(p.notes).includes("Dental"), "notes never carry values");

  const p2 = plan(contact, { removeMoved: true, removeStray: true });
  assert.deepStrictEqual(deletes(p2).sort(), ["close_date", "deal_value", "experience"], "industry / company_size stay: the contacts table reads them");
});

test("a value already in the custom field wins over the old top-level copy", () => {
  const p = plan({ id: "c1", import_file: "a.csv", industry: "Dental", custom_fields: { f1: "Retail" } });
  assert.deepStrictEqual(sets(p), {});
  assert.ok(p.notes.some((n) => n.includes("different values")));
});

test("values saved under the field's name move to its id; values typed as in the file are typed", () => {
  const p = plan({ id: "c2", custom_fields: { "Lead Tier": "gold", Anniversary: "15/08/2015", vip: "Yes", "9size": "₹1,50,000", "Random Col": "x" } });
  assert.deepStrictEqual(sets(p), { "custom_fields.tier": "Gold", "custom_fields.anniv": "2015-08-15", "custom_fields.vip": true, "custom_fields.9size": 150000 });
  assert.deepStrictEqual(deletes(p).sort(), ["custom_fields.Anniversary", "custom_fields.Lead Tier"]);
  assert.ok(p.notes.some((n) => n.includes('"Random Col"')));
});

test("date of birth as typed in the file becomes YYYY-MM-DD (day first unless told otherwise)", () => {
  assert.deepStrictEqual(sets(plan({ id: "c3", created_source: "import", date_of_birth: "05/06/1990" })), { date_of_birth: "1990-06-05" });
  assert.deepStrictEqual(sets(plan({ id: "c3", created_source: "import", date_of_birth: "05/06/1990" }, { dateOrder: "mdy" })), { date_of_birth: "1990-05-06" });
  assert.deepStrictEqual(plan({ id: "c3", created_source: "import", date_of_birth: "1990-06-05" }).changes, []);
});

test("contacts no import touched keep their top-level keys; a repaired contact plans nothing (safe to re-run)", () => {
  assert.deepStrictEqual(plan({ id: "c4", industry: "Dental", custom_fields: {} }).changes, []);
  const repaired = { id: "c5", created_source: "import", industry: "Dental", custom_fields: { f1: "Dental", tier: "Gold", vip: true } };
  assert.deepStrictEqual(plan(repaired).changes, []);
});

test("the write uses field paths and a system stamp so no workflow trigger fires", async () => {
  const calls = [];
  const ref = { id: "c1", update: async (...args) => calls.push(args) };
  class FieldPath { constructor(...p) { this.p = p; } }
  const FieldValue = { delete: () => "DELETE" };
  await R.applyContactRepair(ref, [{ op: "set", path: ["custom_fields", "9size"], value: 3 }, { op: "delete", path: ["custom_fields", "Lead Tier"] }], { FieldPath, FieldValue }, "2026-11-23T00:00:00.000Z");
  const args = calls[0];
  assert.deepStrictEqual(args[0].p, ["custom_fields", "9size"]);
  assert.strictEqual(args[1], 3);
  assert.deepStrictEqual(args[2].p, ["custom_fields", "Lead Tier"]);
  assert.strictEqual(args[3], "DELETE");
  assert.strictEqual(args[4], "automation_meta");
  assert.ok(args[5].last_run_id && !("automation_id" in args[5]));
  const engine = require("../src/automation/engine");
  if (typeof engine.detectContactEvents === "function") {
    const before = { sub_account_id: "s1", custom_fields: { "9size": 1 } };
    const after = { ...before, custom_fields: { "9size": 3 }, automation_meta: args[5] };
    assert.deepStrictEqual(engine.detectContactEvents("c1", before, after), [], "no contact_updated / field_changed events");
  }
  assert.strictEqual(await R.applyContactRepair(ref, [], { FieldPath, FieldValue }), false);
});
