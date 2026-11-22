/**
 * automation/triggers.js write handler: workflows, staff notifications and the follow-up job (contact -> deal copies)
 * run independently, deleted deals carry their last data, and the contact watcher runs the deal sync.
 * Run with: cd functions && node --test test/automation-triggers.test.js
 */
const test = require("node:test");
const assert = require("node:assert");
const { fakeDb, stub, stubFirestoreSdk } = require("./helpers/fakeFirestore");

stubFirestoreSdk();
stub("../src/lib/admin.js", { db: fakeDb, admin: {} });
stub("../src/lib/rateLimit.js", { enforceRateLimit: async () => {} });
stub("../src/mailbox.js", { MAILBOX_SECRETS: [], resolveSendingMailbox: async () => null, sendFromMailbox: async () => ({}) });

const calls = { workflows: [], notify: [], sync: [] };
const behaviour = { workflowsThrow: false, notifyThrows: false };
stub("../src/automation/runner.js", {
  processEvents: async (events) => { calls.workflows.push(events); if (behaviour.workflowsThrow) throw new Error("workflow crashed"); return []; },
  runTest: async () => [], resumeDueRuns: async () => ({}), manualEnroll: async () => null,
});
stub("../src/automation/staffNotify.js", { notifyStaff: async (events) => { calls.notify.push(events); if (behaviour.notifyThrows) throw new Error("mail down"); return []; } });
stub("../src/automation/opportunityJobs.js", { syncContactToDeals: async (...args) => { calls.sync.push(args); return 0; }, syncDealToContact: async () => 0, sweepStaleOpportunities: async () => ({}) });

const engine = require("../src/automation/engine");
const { writtenHandler } = require("../src/automation/triggers");

const snap = (data) => ({ exists: Boolean(data), data: () => data });
const fire = (handler, before, after, docId = "d1") => handler({ id: "ev1", document: `Deal/${docId}`, params: { docId }, data: { before: snap(before), after: snap(after) } });
const reset = () => { calls.workflows.length = 0; calls.notify.length = 0; calls.sync.length = 0; behaviour.workflowsThrow = false; behaviour.notifyThrows = false; };

const deal = { sub_account_id: "s1", contact_id: "c1", pipeline_id: "p1", stage: "New", stage_id: "st1", status: "open", title: "Deal" };

test("a crashing workflow does not stop the staff notification (and the other way round)", async () => {
  reset();
  behaviour.workflowsThrow = true;
  const handler = writtenHandler(engine.detectDealEvents);
  await fire(handler, deal, { ...deal, owner_id: "u1" });
  assert.strictEqual(calls.workflows.length, 1);
  assert.strictEqual(calls.notify.length, 1);
  assert.deepStrictEqual(calls.notify[0].map((e) => e.type), [engine.TRIGGER_TYPES.OPPORTUNITY_ASSIGNED, engine.TRIGGER_TYPES.OPPORTUNITY_CHANGED]);

  reset();
  behaviour.notifyThrows = true;
  let after = 0;
  await fire(writtenHandler(engine.detectDealEvents, { afterWrite: async () => { after++; } }), deal, { ...deal, status: "won" });
  assert.strictEqual(calls.workflows.length, 1);
  assert.strictEqual(after, 1);
});

test("deleted deals reach workflows with their last data; writes without events skip both", async () => {
  reset();
  const handler = writtenHandler(engine.detectDealEvents);
  await fire(handler, deal, null);
  assert.strictEqual(calls.workflows[0][0].type, engine.TRIGGER_TYPES.OPPORTUNITY_DELETED);
  assert.deepStrictEqual(calls.workflows[0][0].record, { id: "d1", ...deal });

  reset();
  await fire(handler, deal, { ...deal, contact_name: "New name" });
  assert.strictEqual(calls.workflows.length, 0);
  assert.strictEqual(calls.notify.length, 0);
});

test("the contact watcher keeps deal copies in step (also on delete), even when workflows crash", async () => {
  reset();
  const { writeHandlers } = require("../src/automation/triggers");
  const contact = { sub_account_id: "s1", first_name: "Jane" };
  await fire(writeHandlers.Contact, contact, null, "c1");
  assert.deepStrictEqual(calls.sync, [["c1", contact, null]]);
  assert.strictEqual(calls.workflows.length, 0); // deleting a contact is not a workflow trigger

  reset();
  behaviour.workflowsThrow = true;
  await fire(writeHandlers.Contact, contact, { ...contact, first_name: "Janet" }, "c1");
  assert.strictEqual(calls.workflows.length, 1);
  assert.strictEqual(calls.sync.length, 1);
});
