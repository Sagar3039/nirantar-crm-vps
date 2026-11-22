/** CRM wave: legacy Opportunity -> Deal migration, contact merge, contact payments, assignees. */
const test = require("node:test");
const assert = require("node:assert");
const { store, fakeDb } = require("./helpers/fakeFirestore");
const M = require("../src/wave/crmModel");

const put = (coll, id, data) => store.set(`${coll}/${id}`, JSON.parse(JSON.stringify(data)));
const get = (coll, id) => store.get(`${coll}/${id}`);
const reset = () => store.clear();

test("legacyOpportunityToDeal maps the legacy field names", () => {
  const pipelines = [{ id: "p1", name: "Sales", stages: [{ name: "New" }, { name: "Won" }] }, { id: "p2", name: "Retention", stages: [{ name: "Check-in" }] }];
  const d = M.legacyOpportunityToDeal(
    { name: "Acme deal", stage_name: "Check-in", pipeline_name: "retention", monetary_value: "1500", status: "open", contact_id: "c1", sub_account_id: "s1" },
    { pipelines, agencyId: "ag1", now: "2026-01-01T00:00:00.000Z" }
  );
  assert.equal(d.title, "Acme deal");
  assert.equal(d.stage, "Check-in");
  assert.equal(d.pipeline_id, "p2");
  assert.equal(d.value, 1500);
  assert.equal(d.status, "open");
  assert.equal(d.agency_id, "ag1");
  assert.equal(d.sub_account_id, "s1");
  assert.equal(d.migrated_from, "Opportunity");
});

test("legacyOpportunityToDeal falls back to the default pipeline and its first stage", () => {
  const pipelines = [{ id: "p1", name: "A", stages: [{ name: "Lead In" }] }, { id: "p2", name: "B", is_default: true, stages: [{ name: "First" }] }];
  const d = M.legacyOpportunityToDeal({ name: "X", status: "weird", sub_account_id: "s1" }, { pipelines });
  assert.equal(d.pipeline_id, "p2");
  assert.equal(d.stage, "First");
  assert.equal(d.status, "open");
  assert.equal(d.value, 0);
});

test("runMigrateOpportunities copies legacy docs to Deal with the same id and removes mirrors", async () => {
  reset();
  put("Pipeline", "p1", { name: "Sales", sub_account_id: "s1", stages: [{ name: "New" }] });
  put("Opportunity", "o1", { name: "Legacy", stage_name: "New", pipeline_name: "Sales", monetary_value: 10, sub_account_id: "s1" });
  put("Opportunity", "o2", { title: "Mirror", stage: "New", sub_account_id: "s1" });
  put("Deal", "o2", { title: "Mirror", stage: "New", sub_account_id: "s1" });
  put("Opportunity", "o3", { name: "Other tenant", sub_account_id: "s2" });
  const r = await M.runMigrateOpportunities(fakeDb, { accountId: "s1", agencyId: "ag" });
  assert.deepStrictEqual(r, { migrated: 1, mirrorsRemoved: 1, total: 2 });
  assert.equal(get("Deal", "o1").title, "Legacy");
  assert.equal(get("Deal", "o1").pipeline_id, "p1");
  assert.equal(get("Deal", "o1").value, 10);
  assert.equal(get("Opportunity", "o1"), undefined);
  assert.equal(get("Opportunity", "o2"), undefined);
  assert.ok(get("Opportunity", "o3"), "another tenant's doc is untouched");
});

test("buildMergedContact honours field choices, unions tags and keeps other emails", () => {
  const p = { id: "a", first_name: "Ann", email: "ann@x.com", phone: "", tags: ["VIP"], custom_fields: { f1: "p" } };
  const d = { id: "b", first_name: "Annie", email: "annie@y.com", phone: "+1 555 0100", tags: ["vip", "lead"], custom_fields: { f1: "d", f2: "only-d" } };
  const m = M.buildMergedContact(p, [d], { first_name: "b", "custom_fields.f1": "b" });
  assert.equal(m.first_name, "Annie");
  assert.equal(m.email, "ann@x.com");
  assert.equal(m.phone, "+1 555 0100", "empty primary field falls back to the duplicate");
  assert.deepStrictEqual(m.tags, ["VIP", "lead"]);
  assert.deepStrictEqual(m.custom_fields, { f1: "d", f2: "only-d" });
  assert.deepStrictEqual(m.additional_emails, ["annie@y.com"]);
  assert.deepStrictEqual(m.merged_contact_ids, ["b"]);
});

test("runMergeContacts re-points related records inside the tenant and deletes duplicates", async () => {
  reset();
  put("Contact", "a", { first_name: "Ann", sub_account_id: "s1", tags: ["x"] });
  put("Contact", "b", { first_name: "Ann", last_name: "B", sub_account_id: "s1", tags: ["y"] });
  put("Activity", "act1", { contact_id: "b", contact_name: "Ann B", sub_account_id: "s1" });
  put("Deal", "d1", { contact_id: "b", sub_account_id: "s1" });
  put("PayInvoice", "i1", { contact_id: "b", account_id: "s1" });
  put("Task", "t1", { contact_id: "b", sub_account_id: "OTHER" });
  const r = await M.runMergeContacts(fakeDb, { accountId: "s1", primaryId: "a", duplicateIds: ["b"], fieldChoices: { last_name: "b" } });
  assert.equal(r.mergedCount, 1);
  assert.equal(get("Activity", "act1").contact_id, "a");
  assert.equal(get("Activity", "act1").contact_name, "Ann B");
  assert.equal(get("Deal", "d1").contact_id, "a");
  assert.equal(get("PayInvoice", "i1").contact_id, "a");
  assert.equal(get("Task", "t1").contact_id, "b", "records of another tenant are not touched");
  assert.equal(r.skipped, 1);
  assert.equal(get("Contact", "b"), undefined);
  assert.deepStrictEqual(get("Contact", "a").tags, ["x", "y"]);
  assert.equal(get("Contact", "a").last_name, "B");
});

test("runMergeContacts refuses contacts from another sub-account and empty input", async () => {
  reset();
  put("Contact", "a", { sub_account_id: "s1" });
  put("Contact", "z", { sub_account_id: "s2" });
  await assert.rejects(M.runMergeContacts(fakeDb, { accountId: "s1", primaryId: "a", duplicateIds: ["z"] }), (e) => e.code === "permission-denied");
  await assert.rejects(M.runMergeContacts(fakeDb, { accountId: "s1", primaryId: "a", duplicateIds: [] }), (e) => e.code === "invalid-argument");
  assert.ok(get("Contact", "z"));
});

test("runListContactPayments returns the contact's invoices and their transactions only", async () => {
  reset();
  put("Contact", "c1", { sub_account_id: "s1", email: "Pat@X.com" });
  put("PayInvoice", "i1", { account_id: "s1", contact_id: "c1", number: "INV-1", status: "sent", total_cents: 5000, currency: "inr", public_token: "tok", created_at: "2026-01-02" });
  put("PayInvoice", "i2", { account_id: "s1", customer_email: "pat@x.com", status: "draft", total_cents: 100, public_token: "hidden", created_at: "2026-01-01" });
  put("PayInvoice", "i3", { account_id: "s1", contact_id: "c2", total_cents: 1 });
  put("PayInvoice", "i4", { account_id: "s2", contact_id: "c1", total_cents: 1 });
  put("PayTransaction", "t1", { account_id: "s1", source: "invoice", source_id: "i1", amount_cents: 5000, status: "succeeded" });
  put("PayTransaction", "t2", { account_id: "s1", source: "manual", amount_cents: 9 });
  const r = await M.runListContactPayments(fakeDb, { accountId: "s1", contactId: "c1" });
  assert.deepStrictEqual(r.invoices.map((i) => i.id), ["i1", "i2"]);
  assert.equal(r.invoices[1].public_token, null, "drafts have no public link");
  assert.deepStrictEqual(r.transactions.map((t) => t.id), ["t1"]);
  // The contact page formats amounts in this currency (it printed "$" for everything).
  assert.equal(r.invoices[0].currency, "INR");
  assert.equal(r.invoices[1].currency, null);
  await assert.rejects(M.runListContactPayments(fakeDb, { accountId: "s2", contactId: "c1" }), (e) => e.code === "not-found");
});

test("runListAssignees lists active assigned users, the owner and agency owners", async () => {
  reset();
  put("Users", "u1", { email: "a@x.com", first_name: "Amy", last_name: "Lee", assigned_subaccounts: ["s1"], status: "active" });
  put("Users", "u2", { email: "b@x.com", assigned_subaccounts: ["s1"], status: "pending" });
  put("Users", "u3", { email: "own@x.com", display_name: "Owner", agency_id: "ag", role: "agency_owner" });
  put("Users", "u4", { email: "z@x.com", assigned_subaccounts: ["s9"] });
  const users = await M.runListAssignees(fakeDb, { accountId: "s1", subAccount: { agency_id: "ag" } });
  assert.deepStrictEqual(users.map((u) => u.id).sort(), ["u1", "u3"]);
  assert.equal(users.find((u) => u.id === "u1").name, "Amy Lee");
});
