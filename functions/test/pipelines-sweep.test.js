/**
 * Opportunities / Pipelines sweep (docs/audit/PIPELINES_SWEEP_2026-11-22.md), server side:
 *   - deals created by workflows / the API / lead ads follow the account's currency (INR for Indian accounts), not USD
 *   - renaming a stage (the board's two-step relink of older name-only deals) fires no "stage changed" workflow,
 *     while a real move still does
 * Run with: cd functions && node --test test/pipelines-sweep.test.js
 */
const test = require("node:test");
const assert = require("node:assert");
const { store, fakeDb, stub, stubFirestoreSdk } = require("./helpers/fakeFirestore");

stubFirestoreSdk();
stub("../src/lib/admin.js", { db: fakeDb, admin: {} });
{ const hooks = require("../src/billing/hooks.js"); hooks.checkCanSend = async () => {}; hooks.checkNotLocked = async () => {}; }
stub("../src/lib/rateLimit.js", { enforceRateLimit: async () => {} });
stub("../src/twilioMessaging.js", { deliverSms: async () => ({ sid: "SM1", formattedTo: "", isWhatsApp: false }) });
stub("../src/mailbox.js", { MAILBOX_SECRETS: [], resolveSendingMailbox: async () => ({ provider: "gmail" }), sendFromMailbox: async () => ({ from: "owner@x.com", provider: "gmail" }) });

const dealModel = require("../src/lib/dealModel");
const engine = require("../src/automation/engine");
const runner = require("../src/automation/runner");
const T = engine.TRIGGER_TYPES;

test("currencyFor: saved currency, else the account's country, else its time zone, else INR (never a silent USD)", () => {
  assert.strictEqual(dealModel.currencyFor({ business_currency: "aed" }), "AED");
  assert.strictEqual(dealModel.currencyFor({ currency: "GBP", country: "India" }), "GBP");
  assert.strictEqual(dealModel.currencyFor({ country: "India" }), "INR");
  assert.strictEqual(dealModel.currencyFor({ country: "IN" }), "INR");
  assert.strictEqual(dealModel.currencyFor({ country: "United States" }), "USD");
  assert.strictEqual(dealModel.currencyFor({ timezone: "Asia/Kolkata" }), "INR");
  assert.strictEqual(dealModel.currencyFor({ timezone: "America/Chicago" }), "USD");
  assert.strictEqual(dealModel.currencyFor({ timezone: "Australia/Sydney" }), "AUD");
  assert.strictEqual(dealModel.currencyFor({ name: "No settings yet" }), "INR");
  assert.strictEqual(dealModel.currencyFor(null), "INR");
  assert.strictEqual(dealModel.currencyFor({ business_currency: "rupees", country: "India" }), "INR"); // not a code
});

test("a workflow-created opportunity in an Indian account without a saved currency is in INR (shown as ₹ on the board)", async () => {
  store.clear();
  store.set("SubAccount/s1", { agency_id: "ag1", name: "Clinic", country: "India", timezone: "Asia/Kolkata" });
  store.set("Users/owner", { email: "owner@x.com", status: "active", agency_id: "ag1", role: "agency_owner" });
  store.set("Contact/c1", { sub_account_id: "s1", first_name: "Jane", last_name: "Roe", email: "jane@x.com", phone: "+919876543210", tags: [], status: "lead" });
  store.set("Pipeline/p1", { sub_account_id: "s1", name: "Sales", stages: [{ id: "st1", name: "New" }, { id: "st2", name: "Qualified" }] });
  store.set("Automation/w1", {
    id: "w1", sub_account_id: "s1", name: "WF", status: "active", owner_uid: "owner", settings: { allow_reenrollment: true },
    triggers: [{ id: "t", type: "contact_created", config: {} }],
    steps: [{ id: "s_c", kind: "action", type: "create_update_opportunity", config: { v: 2, pipeline_id: "p1", stage_id: "st1", title: "Deal", value: "50000" } }],
  });
  await runner.processEvents([{ subAccountId: "s1", contactId: "c1", collection: "Contact", type: "contact_created", payload: {} }], "cur1");
  const deals = [...store.entries()].filter(([k]) => k.startsWith("Deal/")).map(([, v]) => v);
  assert.strictEqual(deals.length, 1);
  assert.strictEqual(deals[0].currency, "INR");
  assert.strictEqual(deals[0].value, 50000);
});

test("legacy Opportunity -> Deal migration: account currency, the stage's win probability (no flat 50%), stage id", async () => {
  const crm = require("../src/wave/crmModel");
  const pipelines = [{ id: "p1", name: "Sales", is_default: true, stages: [{ id: "st1", name: "New" }, { id: "st2", name: "Proposal", probability: 60 }] }];
  const d = crm.legacyOpportunityToDeal({ name: "Old deal", stage_name: "proposal", monetary_value: "25000", status: "open", sub_account_id: "s1" }, { pipelines, currency: "INR" });
  assert.strictEqual(d.currency, "INR");
  assert.strictEqual(d.probability, null); // null = the stage's (60%), as for every other deal
  assert.strictEqual(d.stage_id, "st2");
  assert.strictEqual(d.stage, "Proposal");
  // Its own values win.
  const own = crm.legacyOpportunityToDeal({ name: "X", currency: "USD", probability: 35, sub_account_id: "s1" }, { pipelines, currency: "INR" });
  assert.strictEqual(own.currency, "USD");
  assert.strictEqual(own.probability, 35);
  // Nothing known about the account: the product default, not USD.
  assert.strictEqual(crm.legacyOpportunityToDeal({ name: "Y", sub_account_id: "s1" }, { pipelines }).currency, "INR");

  store.clear();
  store.set("Pipeline/p1", { ...pipelines[0], sub_account_id: "s1" });
  store.set("Opportunity/o1", { name: "Legacy", stage_name: "Proposal", monetary_value: 10, sub_account_id: "s1" });
  const r = await crm.runMigrateOpportunities(fakeDb, { accountId: "s1", agencyId: "ag1", currency: "INR" });
  assert.strictEqual(r.migrated, 1);
  assert.strictEqual(store.get("Deal/o1").currency, "INR");
  assert.strictEqual(store.get("Deal/o1").probability, null);
});

test("renaming a stage: the two-step relink of a name-only deal fires no stage-changed event; a real move does", () => {
  const base = { sub_account_id: "s1", contact_id: "c1", pipeline_id: "p1", status: "open", title: "Older deal" };
  const nameOnly = { ...base, stage: "Proposal" }; // saved before deals carried stage ids
  // Step 1 (pipelineAdmin.relinkRenamedStages): the id, under the old name.
  const linked = { ...nameOnly, stage_id: "s2" };
  assert.deepStrictEqual(engine.detectDealEvents("d1", nameOnly, linked), []);
  // Step 2 (pipelineOps.renameStageOnDeals): the new name, same id.
  const renamed = { ...linked, stage: "Quote Sent" };
  assert.deepStrictEqual(engine.detectDealEvents("d1", linked, renamed), []);
  // What one combined write looked like to the engine: a move from "Proposal" to "Quote Sent" (workflows fired).
  assert.ok(engine.detectDealEvents("d1", nameOnly, renamed).some((e) => e.type === T.OPPORTUNITY_STAGE_CHANGED));
  // A real drag on the board still fires, for old and new deals alike.
  const moved = engine.detectDealEvents("d1", renamed, { ...renamed, stage_id: "s3", stage: "Negotiation" });
  assert.deepStrictEqual(moved.map((e) => e.type), [T.OPPORTUNITY_STAGE_CHANGED, T.OPPORTUNITY_CHANGED]);
  assert.strictEqual(moved[0].payload.from_stage_id, "s2");
  const status = engine.detectDealEvents("d1", renamed, { ...renamed, status: "won" });
  assert.deepStrictEqual(status.map((e) => e.type), [T.OPPORTUNITY_STATUS_CHANGED, T.OPPORTUNITY_CHANGED]);
});
