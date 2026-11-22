/**
 * Contact "Last Activity" (functions/src/lib/lastActivity.js): which records count, the forward-only transaction
 * (newer wins, older / redelivered ignored, concurrent writes, other tenants), the Activity / Appointment / Deal
 * triggers, payments and documents, the server smart-list field, and the backfill script.
 * Run: cd functions && node --test test/last-activity.test.js
 */
const test = require("node:test");
const assert = require("node:assert");
const path = require("node:path");
const { makeDb, FieldValue } = require("./helpers/memoryDb");

let db = makeDb();
// Everything below that reaches for the Admin SDK gets the current in-memory db.
const adminStub = { get db() { return db; }, admin: {} };
function stub(rel, exports_) {
  const abs = require.resolve(path.join(__dirname, "..", rel));
  require.cache[abs] = { id: abs, filename: abs, loaded: true, exports: exports_ };
}
require.cache[require.resolve("firebase-admin/firestore")] = { id: "fs", filename: "fs", loaded: true, exports: { FieldValue, FieldPath: { documentId: () => "__name__" } } };
stub("src/lib/admin.js", adminStub);
stub("src/lib/rateLimit.js", { enforceRateLimit: async () => {} });
stub("src/mailbox.js", { MAILBOX_SECRETS: [], resolveSendingMailbox: async () => null, sendFromMailbox: async () => ({}) });
const workflowCalls = [];
stub("src/automation/runner.js", {
  processEvents: async (events) => { workflowCalls.push(events); return []; },
  runTest: async () => [], resumeDueRuns: async () => ({}), manualEnroll: async () => null, retargetAppointmentWaits: async () => 0,
});
stub("src/automation/staffNotify.js", { notifyStaff: async () => [] });
stub("src/automation/opportunityJobs.js", { syncContactToDeals: async () => 0, sweepStaleOpportunities: async () => ({}) });
stub("src/automation/sweeps.js", { syncTaskReminders: async () => 0, runMinuteSweeps: async () => ({}), runDailySweeps: async () => ({}) });
stub("src/reporting/report.js", { applyWrite: async () => 0 }); // roll-ups have their own tests (reporting.test.js)
stub("src/lib/notifyEvents.js", { formSubmitted: async () => {}, paymentWritten: async () => {} });

const LA = require("../src/lib/lastActivity");
const { writeHandlers } = require("../src/automation/triggers");
const backfill = require("../scripts/backfillLastActivity");

const T0 = Date.parse("2026-11-20T10:00:00.000Z");
const iso = (ms) => new Date(ms).toISOString();
const MIN = 60000;
const contact = (id, extra = {}) => db.store.set(`Contact/${id}`, { sub_account_id: "S1", first_name: id, ...extra });
const read = (id) => db.store.get(`Contact/${id}`);
const snap = (data) => ({ exists: Boolean(data), data: () => data });
const fire = (handler, coll, id, before, after) => handler({ id: `ev_${id}`, document: `${coll}/${id}`, params: { docId: id }, data: { before: snap(before), after: snap(after) } });
const fresh = () => { db = makeDb(); workflowCalls.length = 0; };

// ------------------------------------------------------------------------------------------------- what counts
test("classifyActivity: messages both ways, calls, notes, tasks, bookings, forms, lead ads, deals, files count", () => {
  const at = iso(T0);
  const kind = (a) => LA.classifyActivity({ created_date: at, ...a })?.type ?? null;
  assert.equal(kind({ type: "sms", direction: "inbound" }), "sms_inbound");
  assert.equal(kind({ type: "whatsapp", direction: "outbound", automated: true, automation_id: "wf1" }), "whatsapp_outbound", "a workflow send reached the contact");
  assert.equal(kind({ type: "email", direction: "outbound", campaign_id: "c1" }), "email_outbound");
  assert.equal(kind({ type: "email", direction: "inbound" }), "email_inbound");
  assert.equal(kind({ type: "live_chat", direction: "inbound" }), "chat_inbound");
  assert.equal(kind({ type: "facebook", direction: "outbound" }), "facebook_outbound");
  assert.equal(kind({ type: "instagram", direction: "inbound" }), "instagram_inbound");
  assert.equal(kind({ type: "call", direction: "inbound", status: "ringing" }), "call_inbound");
  assert.equal(kind({ type: "call", direction: "outbound", status: "initiated" }), "call_outbound");
  assert.equal(kind({ type: "voicemail" }), "voicemail");
  assert.equal(kind({ type: "note", title: "Note", description: "Called back" }), "note");
  assert.equal(kind({ type: "note", title: "Internal Comment", direction: "internal" }), "note");
  assert.equal(kind({ type: "task", title: "Follow up" }), "task");
  assert.equal(kind({ type: "meeting", title: "Booked: Demo" }), "appointment");
  assert.equal(kind({ type: "meeting", title: "Reminder sent: Demo" }), "appointment");
  assert.equal(kind({ type: "appointment", title: "Appointment Booked: X" }), "appointment");
  assert.equal(kind({ type: "form_submission" }), "form");
  assert.equal(kind({ type: "lead_ad", direction: "inbound" }), "lead_ad");
  assert.equal(kind({ type: "opportunity", title: "Opportunity Moved: A" }), "opportunity");
  assert.equal(kind({ type: "document", title: "Document Added: x.pdf" }), "document");
  assert.equal(LA.classifyActivity({ type: "sms", direction: "inbound", created_date: at }).at, T0);
});

test("classifyActivity: system noise does not count", () => {
  const kind = (a) => LA.classifyActivity({ created_date: iso(T0), ...a })?.type ?? null;
  assert.equal(kind({ type: "contact", title: "Contact created", system: true }), null);
  assert.equal(kind({ type: "note", title: "Contact Updated" }), null, "profile edits");
  assert.equal(kind({ type: "note", title: "SMS opt-out", sender_name: "System", automated: true }), null);
  assert.equal(kind({ type: "note", title: "Clicked trigger link", owner_name: "Trigger link" }), null);
  assert.equal(kind({ type: "note", title: "Workflow note", automation_id: "wf1" }), null);
  assert.equal(kind({ type: "note", title: "Merged 2 duplicate contacts" }), null);
  assert.equal(kind({ type: "task", title: "Call", automation_id: "wf1" }), null, "a workflow's task");
  assert.equal(kind({ type: "email_event", event: "open", automated: true }), null, "opens / clicks / bounces");
  assert.equal(kind({ type: "import", action: "contact_import" }), null);
  assert.equal(kind({ type: "team", action: "invite_accepted" }), null);
  assert.equal(kind({ type: "email", direction: "outbound", status: "failed" }), null, "a send that failed outright");
  assert.equal(kind({ type: "sms", direction: "outbound", status: "undelivered" }), null);
  assert.equal(kind({ type: "sms" }), null, "a message with no direction");
  assert.equal(kind({ type: "call", direction: "internal" }), null);
  assert.equal(kind({ type: "something_new" }), null);
});

test("candidates: created, re-pointed by a merge, task completed; appointment and deal writes", () => {
  const a = { type: "sms", direction: "inbound", contact_id: "c1", sub_account_id: "S1", created_date: iso(T0) };
  assert.deepEqual(LA.activityCandidate(null, a), { contactId: "c1", subAccountId: "S1", type: "sms_inbound", at: T0 });
  assert.equal(LA.activityCandidate(a, { ...a, status: "delivered" }), null, "a delivery receipt is not new activity");
  assert.equal(LA.activityCandidate(a, { ...a, contact_id: "c2" }).contactId, "c2", "a merge moves it to the kept contact");
  assert.equal(LA.activityCandidate(null, { ...a, contact_id: null }), null);
  assert.equal(LA.activityCandidate(null, { ...a, sub_account_id: "" }), null);
  const task = { type: "task", contact_id: "c1", sub_account_id: "S1", created_date: iso(T0), status: "pending" };
  const done = LA.activityCandidate(task, { ...task, status: "completed", completed_at: iso(T0 + 5 * MIN) });
  assert.deepEqual([done.type, done.at], ["task", T0 + 5 * MIN]);
  assert.equal(LA.activityCandidate(task, { ...task, title: "renamed" }), null);

  const ap = { contact_id: "c1", sub_account_id: "S1", created_at: iso(T0), start_time: "2026-12-01T09:00:00.000Z", status: "booked" };
  assert.deepEqual(LA.appointmentCandidate(null, ap), { contactId: "c1", subAccountId: "S1", type: "appointment", at: T0 });
  assert.equal(LA.appointmentCandidate(null, { ...ap, external_provider: "google" }), null, "calendar-sync copies");
  assert.equal(LA.appointmentCandidate(ap, { ...ap, title: "x" }), null);
  assert.equal(LA.appointmentCandidate(ap, { ...ap, status: "cancelled", updated_at: iso(T0 + MIN) }).at, T0 + MIN);
  assert.equal(LA.appointmentCandidate(ap, { ...ap, start_time: "2026-12-02T09:00:00.000Z", updated_at: iso(T0 + 2 * MIN) }).at, T0 + 2 * MIN);
  assert.equal(LA.appointmentCandidate({ ...ap, last_synced_at: "a" }, { ...ap, status: "cancelled", last_synced_at: "b" }), null, "the sync rewriting its copy");

  const deal = { contact_id: "c1", sub_account_id: "S1", pipeline_id: "p1", stage_id: "s1", stage: "New", status: "open", created_at: iso(T0) };
  assert.equal(LA.dealCandidate(null, deal).type, "opportunity");
  assert.equal(LA.dealCandidate(null, { ...deal, created_source: "import" }), null, "imports");
  assert.equal(LA.dealCandidate(null, { ...deal, migrated_from: "Opportunity" }), null, "migrations");
  assert.equal(LA.dealCandidate(null, { ...deal, automation_meta: { last_run_id: "r1" } }), null, "a workflow made it");
  assert.equal(LA.dealCandidate(deal, { ...deal, stage_id: "s2", stage: "Won", updated_at: iso(T0 + MIN) }).at, T0 + MIN);
  assert.equal(LA.dealCandidate(deal, { ...deal, status: "won", updated_at: iso(T0 + MIN) }).at, T0 + MIN);
  assert.equal(LA.dealCandidate(deal, { ...deal, title: "renamed" }), null, "edits that are not a move");
  assert.equal(LA.dealCandidate(deal, { ...deal, stage_id: "s2", automation_meta: { last_run_id: "r1", automation_id: "wf" } }), null, "a workflow moved it");
});

test("lastActivityPatch (form / chat / lead-ad writers): only forward", () => {
  assert.deepEqual(LA.lastActivityPatch(null, iso(T0), "form"), { last_activity_at: iso(T0), last_activity_type: "form" });
  assert.deepEqual(LA.lastActivityPatch({ last_activity_at: iso(T0 - MIN) }, iso(T0), "lead_ad"), { last_activity_at: iso(T0), last_activity_type: "lead_ad" });
  assert.deepEqual(LA.lastActivityPatch({ last_activity_at: iso(T0 + MIN) }, iso(T0), "lead_ad"), {}, "an imported past lead never moves a newer time back");
  assert.deepEqual(LA.lastActivityPatch({ last_activity_at: iso(T0) }, iso(T0), "form"), {});
  assert.deepEqual(LA.lastActivityPatch(null, "not a date", "form"), {});
  assert.deepEqual(LA.lastActivityPatch(null, iso(T0), "bogus"), {});
});

// ------------------------------------------------------------------------------------------------- the transaction
test("touchLastActivity: newer wins, older and equal are ignored, nothing else on the contact changes", async () => {
  fresh();
  contact("c1", { updated_at: "2026-01-01T00:00:00.000Z", updated_date: "2026-01-01T00:00:00.000Z" });
  const touch = (at, type = "sms_inbound", extra = {}) => LA.touchLastActivity(db, { contactId: "c1", subAccountId: "S1", type, at, now: T0 + 60 * MIN, ...extra });
  assert.equal(await touch(T0), "updated");
  assert.deepEqual([read("c1").last_activity_at, read("c1").last_activity_type], [iso(T0), "sms_inbound"]);
  assert.equal(read("c1").updated_at, "2026-01-01T00:00:00.000Z", "not an edit: updated_at untouched");
  assert.equal(read("c1").updated_date, "2026-01-01T00:00:00.000Z");
  assert.equal(await touch(T0 - 10 * MIN, "note"), "unchanged", "older");
  assert.equal(await touch(T0, "note"), "unchanged", "same time (a redelivered event)");
  assert.equal(await touch(T0 + 5 * MIN, "email_outbound"), "updated");
  assert.deepEqual([read("c1").last_activity_at, read("c1").last_activity_type], [iso(T0 + 5 * MIN), "email_outbound"]);
  assert.equal(read("c1").first_name, "c1");
});

test("touchLastActivity: same kind within a minute is coalesced, another kind is not", async () => {
  fresh();
  contact("c1");
  const touch = (at, type) => LA.touchLastActivity(db, { contactId: "c1", subAccountId: "S1", type, at, now: T0 + 60 * MIN });
  assert.equal(await touch(T0, "chat_inbound"), "updated");
  assert.equal(await touch(T0 + 20000, "chat_inbound"), "unchanged", "a chat back-and-forth does not rewrite the contact each line");
  assert.equal(await touch(T0 + 30000, "chat_outbound"), "updated", "a reply is a different kind");
  assert.equal(await touch(T0 + 2 * MIN, "chat_outbound"), "updated", "past the window");
  assert.equal(read("c1").last_activity_at, iso(T0 + 2 * MIN));
});

test("touchLastActivity: missing contacts, other tenants, bad input, future times", async () => {
  fresh();
  contact("c1");
  contact("c2", { sub_account_id: "S2" });
  const writesBefore = db.writes.length;
  assert.equal(await LA.touchLastActivity(db, { contactId: "nope", subAccountId: "S1", type: "note", at: T0 }), "missing");
  assert.equal(db.store.has("Contact/nope"), false, "never creates a contact");
  assert.equal(await LA.touchLastActivity(db, { contactId: "c2", subAccountId: "S1", type: "note", at: T0 }), "other_account");
  assert.equal(read("c2").last_activity_at, undefined);
  assert.equal(await LA.touchLastActivity(db, { contactId: "a/b", type: "note", at: T0 }), "invalid");
  assert.equal(await LA.touchLastActivity(db, { contactId: "c1", type: "made_up", at: T0 }), "invalid");
  assert.equal(db.writes.length, writesBefore);
  // A clock far ahead is taken as "now"; no date at all too.
  assert.equal(await LA.touchLastActivity(db, { contactId: "c1", subAccountId: "S1", type: "email_inbound", at: "2099-01-01T00:00:00.000Z", now: T0 }), "updated");
  assert.equal(read("c1").last_activity_at, iso(T0));
  contact("c3");
  await LA.touchLastActivity(db, { contactId: "c3", type: "note", at: null, now: T0 });
  assert.equal(read("c3").last_activity_at, iso(T0));
});

test("touchLastActivity: concurrent writes end on the newest, whatever order they commit in", async () => {
  fresh();
  contact("c1");
  const times = [T0 + 3 * MIN, T0 + 9 * MIN, T0 + MIN, T0 + 5 * MIN];
  const types = ["sms_inbound", "note", "email_outbound", "call_inbound"];
  const out = await Promise.all(times.map((at, i) => LA.touchLastActivity(db, { contactId: "c1", subAccountId: "S1", type: types[i], at, now: T0 + 60 * MIN })));
  assert.deepEqual([read("c1").last_activity_at, read("c1").last_activity_type], [iso(T0 + 9 * MIN), "note"]);
  assert.ok(out.includes("updated"));
  // The other order too.
  fresh();
  contact("c1");
  await Promise.all([...times].reverse().map((at, i) => LA.touchLastActivity(db, { contactId: "c1", subAccountId: "S1", type: types[i], at, now: T0 + 60 * MIN })));
  assert.equal(read("c1").last_activity_at, iso(T0 + 9 * MIN));
});

// ------------------------------------------------------------------------------------------------- the triggers
test("Activity trigger: a new message moves the contact forward; redelivery, older and noise do not", async () => {
  fresh();
  contact("c1");
  contact("x1", { sub_account_id: "S2" });
  const sms = { type: "sms", direction: "inbound", contact_id: "c1", sub_account_id: "S1", created_date: iso(T0) };
  await fire(writeHandlers.Activity, "Activity", "a1", null, sms);
  assert.deepEqual([read("c1").last_activity_at, read("c1").last_activity_type], [iso(T0), "sms_inbound"]);
  await fire(writeHandlers.Activity, "Activity", "a1", null, sms); // redelivered
  await fire(writeHandlers.Activity, "Activity", "a0", null, { ...sms, created_date: iso(T0 - 60 * MIN) }); // older, e.g. a back-dated email
  assert.equal(read("c1").last_activity_at, iso(T0));
  await fire(writeHandlers.Activity, "Activity", "e1", null, { type: "email_event", event: "open", automated: true, contact_id: "c1", sub_account_id: "S1", created_date: iso(T0 + 10 * MIN) });
  await fire(writeHandlers.Activity, "Activity", "n1", null, { type: "note", title: "Contact Updated", contact_id: "c1", sub_account_id: "S1", created_date: iso(T0 + 10 * MIN) });
  assert.equal(read("c1").last_activity_at, iso(T0), "noise ignored");
  // An Activity in S1 cannot touch a contact of S2.
  await fire(writeHandlers.Activity, "Activity", "s1", null, { ...sms, contact_id: "x1", created_date: iso(T0 + 20 * MIN) });
  assert.equal(read("x1").last_activity_at, undefined);
  await fire(writeHandlers.Activity, "Activity", "n2", null, { type: "note", title: "Note", contact_id: "c1", sub_account_id: "S1", created_date: iso(T0 + 30 * MIN) });
  assert.deepEqual([read("c1").last_activity_at, read("c1").last_activity_type], [iso(T0 + 30 * MIN), "note"]);
  // Deleting an activity never moves the time back.
  await fire(writeHandlers.Activity, "Activity", "n2", { type: "note", contact_id: "c1", sub_account_id: "S1" }, null);
  assert.equal(read("c1").last_activity_at, iso(T0 + 30 * MIN));
});

test("Appointment and Deal triggers count bookings and pipeline moves", async () => {
  fresh();
  contact("c1");
  const ap = { contact_id: "c1", sub_account_id: "S1", created_at: iso(T0), start_time: "2026-12-01T09:00:00.000Z", status: "booked" };
  await fire(writeHandlers.Appointment, "Appointment", "ap1", null, ap);
  assert.deepEqual([read("c1").last_activity_at, read("c1").last_activity_type], [iso(T0), "appointment"]);
  await fire(writeHandlers.Appointment, "Appointment", "ap1", ap, { ...ap, status: "cancelled", updated_at: iso(T0 + 10 * MIN) });
  assert.equal(read("c1").last_activity_at, iso(T0 + 10 * MIN));

  const deal = { contact_id: "c1", sub_account_id: "S1", pipeline_id: "p1", stage_id: "s1", stage: "New", status: "open", created_at: iso(T0) };
  await fire(writeHandlers.Deal, "Deal", "d1", deal, { ...deal, stage_id: "s2", stage: "Proposal", updated_at: iso(T0 + 20 * MIN) });
  assert.deepEqual([read("c1").last_activity_at, read("c1").last_activity_type], [iso(T0 + 20 * MIN), "opportunity"]);
  await fire(writeHandlers.Deal, "Deal", "d1", deal, { ...deal, value: 5, updated_at: iso(T0 + 40 * MIN) });
  assert.equal(read("c1").last_activity_at, iso(T0 + 20 * MIN), "a value edit is not a move");
});

test("payments (growth trigger) and e-sign documents count", async () => {
  fresh();
  contact("c1");
  const { growthHandler } = require("../src/automation/growthTriggers");
  const engine = require("../src/automation/engine");
  const handler = growthHandler(engine.detectPaymentEvents);
  const tx = { account_id: "S1", contact_id: "c1", status: "pending", amount_cents: 500, created_at: iso(T0), source: "invoice" };
  await fire(handler, "PayTransaction", "t1", null, tx);
  assert.equal(read("c1").last_activity_at, undefined, "not paid yet");
  await fire(handler, "PayTransaction", "t1", tx, { ...tx, status: "succeeded", updated_at: iso(T0 + 5 * MIN) });
  assert.deepEqual([read("c1").last_activity_at, read("c1").last_activity_type], [iso(T0 + 5 * MIN), "payment"]);
  assert.equal(workflowCalls.length, 1, "the workflows still run");

  const { createContext } = require("../src/documents/context");
  const ctx = createContext({ db, now: () => T0 + 30 * MIN, emit: async () => [] });
  await ctx.emitDocEvent("document_signed", "doc1", { sub_account_id: "S1", recipients: [] }, { id: "r1", contact_id: "c1" });
  assert.deepEqual([read("c1").last_activity_at, read("c1").last_activity_type], [iso(T0 + 30 * MIN), "document"]);
  await ctx.emitDocEvent("document_signed", "doc2", { sub_account_id: "S2", recipients: [] }, { id: "r1", contact_id: "c1" });
  assert.equal(read("c1").last_activity_type, "document", "a document of another sub-account cannot touch it");
});

// ------------------------------------------------------------------------------------------------- readers
test("lastActivityOf (server smart lists): canonical first, then legacy fields; never updated_at", () => {
  const now = T0 + 100 * MIN;
  assert.equal(LA.lastActivityOf({ last_activity_at: iso(T0), last_activity: iso(T0 + MIN) }, now), iso(T0), "the canonical field wins");
  assert.equal(LA.lastActivityOf({ last_activity: iso(T0), last_contacted: iso(T0 + MIN), created_date: iso(T0 - MIN) }, now), iso(T0 + MIN));
  assert.equal(LA.lastActivityOf({ last_contacted: iso(T0), created_date: iso(T0) }, now), null, "the old Add-contact form's creation stamp is not activity");
  assert.equal(LA.lastActivityOf({ updated_at: iso(T0) }, now), null);
  assert.equal(LA.lastActivityOf({ last_activity: "2099-01-01" }, now), null, "garbage from the future");
  const evalSL = require("../src/automation/smartListEval");
  const list = { filters: { match: "all", groups: [{ match: "all", conditions: [{ field: "last_activity", operator: "within_last", value: 7 }] }] } };
  assert.equal(evalSL.matchesSmartList({ id: "a", last_activity_at: iso(T0) }, list, {}, now), true);
  assert.equal(evalSL.matchesSmartList({ id: "b", updated_at: iso(T0) }, list, {}, now), false, "an edit is not activity");
  assert.equal(evalSL.matchesSmartList({ id: "c", last_activity: iso(T0) }, list, {}, now), true, "legacy field");
});

// ------------------------------------------------------------------------------------------------- backfill
function seedHistory() {
  fresh();
  const at = (m) => iso(T0 + m * MIN);
  contact("c1"); // messages + a later note
  contact("c2", { last_activity_at: at(500), last_activity_type: "sms_inbound" }); // already newer than its history
  contact("c3", { last_contacted: at(-100), created_date: at(-100) }); // only the creation stamp: no activity
  contact("c4", { last_activity: at(7), created_source: "form" }); // legacy only
  contact("c5"); // only noise
  contact("c6"); // deal + payment + document
  contact("c7", { sub_account_id: "S2" }); // another sub-account
  const act = (id, a) => db.store.set(`Activity/${id}`, { sub_account_id: "S1", ...a });
  act("a1", { type: "sms", direction: "inbound", contact_id: "c1", created_date: at(1) });
  act("a2", { type: "email", direction: "outbound", contact_id: "c1", created_date: at(3) });
  act("a3", { type: "note", title: "Note", contact_id: "c1", created_date: at(5) });
  act("a4", { type: "email_event", automated: true, contact_id: "c1", created_date: at(90) });
  act("a5", { type: "sms", direction: "inbound", contact_id: "c2", created_date: at(2) });
  act("a6", { type: "contact", title: "Contact created", system: true, contact_id: "c5", created_date: at(1) });
  act("a7", { type: "note", title: "Contact Updated", contact_id: "c5", created_date: at(2) });
  act("a8", { type: "sms", direction: "inbound", contact_id: "c7", created_date: at(4) }); // S1 activity pointing into S2
  act("a9", { type: "sms", direction: "inbound", contact_id: "c1", created_date: "2099-01-01T00:00:00.000Z" }); // future: ignored
  act("a10", { type: "task", title: "Call", contact_id: "c1", created_date: at(0), status: "completed", completed_at: at(6) });
  db.store.set("Appointment/ap1", { sub_account_id: "S1", contact_id: "c1", created_at: at(4) });
  db.store.set("Appointment/ap2", { sub_account_id: "S1", contact_id: "c5", created_at: at(9), external_provider: "google" });
  db.store.set("Deal/d1", { sub_account_id: "S1", contact_id: "c6", created_at: at(10), last_stage_change: at(12) });
  db.store.set("Deal/d2", { sub_account_id: "S1", contact_id: "c5", created_at: at(30), last_stage_change: at(30), created_source: "import" });
  db.store.set("PayTransaction/t1", { account_id: "S1", contact_id: "c6", status: "succeeded", created_at: at(14) });
  db.store.set("PayTransaction/t2", { account_id: "S1", contact_id: "c6", status: "succeeded", created_at: at(40), mode: "test" });
  db.store.set("Document/doc1", { sub_account_id: "S1", contact_id: "c6", blocks: [], sent_at: at(15), recipients: [{ id: "r1", contact_id: "c6", signed_at: at(16) }] });
  db.store.set("SubAccount/S1", { name: "One" });
  db.store.set("SubAccount/S2", { name: "Two" });
}

test("backfill: dry run computes each contact's newest qualifying record and writes nothing", async () => {
  seedHistory();
  const before = db.writes.length;
  const out = await backfill.backfillAccount(db, "S1", { now: T0 + 1000 * MIN, pageSize: 2, idField: "__name__" });
  assert.equal(db.writes.length, before, "dry run");
  const byId = Object.fromEntries(out.changes.map((c) => [c.contactId, c]));
  assert.deepEqual([byId.c1.to, byId.c1.type], [iso(T0 + 6 * MIN), "task"], "the completed task beat the note, the email open and the future SMS are ignored");
  assert.equal(byId.c2, undefined, "already newer: untouched");
  assert.equal(byId.c3, undefined, "a creation stamp is not activity");
  assert.deepEqual([byId.c4.to, byId.c4.type], [iso(T0 + 7 * MIN), "form"], "legacy last_activity folded in");
  assert.equal(byId.c5, undefined, "noise only (contact created, profile edit, calendar sync, deal import)");
  assert.deepEqual([byId.c6.to, byId.c6.type], [iso(T0 + 16 * MIN), "document"], "deal, live payment and signature: the signature is newest");
  assert.equal(byId.c7, undefined, "other sub-account");
  assert.equal(out.contacts, 6);
});

test("backfill: --apply writes forward only, re-running changes nothing, all sub-accounts", async () => {
  seedHistory();
  const logs = [];
  const totals = await backfill.run(db, { apply: true, now: T0 + 1000 * MIN, pageSize: 3, idField: "__name__", log: (l) => logs.push(l) });
  assert.equal(totals.accounts, 2);
  assert.equal(totals.written, 3);
  assert.deepEqual([read("c1").last_activity_at, read("c1").last_activity_type], [iso(T0 + 6 * MIN), "task"]);
  assert.deepEqual([read("c2").last_activity_at], [iso(T0 + 500 * MIN)]);
  assert.equal(read("c3").last_activity_at, undefined);
  assert.equal(read("c7").last_activity_at, undefined, "S2 has no activity of its own");
  assert.ok(logs.some((l) => /S1: 6 contacts, 3 to update, 3 written/.test(l)), logs.join("\n"));
  // A trigger wrote something newer meanwhile: a re-run (or a stale scan) never moves it back.
  db.store.set("Contact/c1", { ...read("c1"), last_activity_at: iso(T0 + 800 * MIN), last_activity_type: "sms_inbound" });
  assert.equal(await backfill.writeOne(db, "S1", { contactId: "c1", to: iso(T0 + 6 * MIN), type: "task" }, T0 + 1000 * MIN), "unchanged");
  assert.equal(read("c1").last_activity_at, iso(T0 + 800 * MIN));
  const again = await backfill.run(db, { apply: true, now: T0 + 1000 * MIN, idField: "__name__", log: () => {} });
  assert.equal(again.changes, 0, "idempotent");
  // A legacy value of unknown kind leaves the type empty.
  fresh();
  contact("z1", { last_activity: iso(T0) });
  await backfill.run(db, { account: "S1", apply: true, now: T0 + MIN, idField: "__name__", log: () => {} });
  assert.deepEqual([read("z1").last_activity_at, read("z1").last_activity_type], [iso(T0), null]);
});

test("backfill: argument parsing", () => {
  assert.deepEqual(backfill.parseArgs(["--apply", "--account=S1", "--page=200"]), { apply: true, account: "S1", page: "200" });
});
