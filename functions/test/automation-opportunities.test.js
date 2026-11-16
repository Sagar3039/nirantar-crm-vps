/**
 * Opportunity automation: deal events (changed / assigned / deleted / stale, pipeline moves, imports), loop guard,
 * trigger filters (pipeline on status, from-stage, changed field), opportunity conditions and merge tags, the
 * Create / update opportunity step (dealWriteFields), Remove opportunity, assign / followers, deals without a contact,
 * the stale sweep and the contact -> deal copies.
 * Run with: cd functions && node --test test/automation-opportunities.test.js
 */
const test = require("node:test");
const assert = require("node:assert");
const { store, fakeDb, stub, stubFirestoreSdk } = require("./helpers/fakeFirestore");

// Batched writes (contact -> deal sync), on top of the shared in-memory Firestore.
fakeDb.batch = () => {
  const ops = [];
  return { update: (ref, data) => ops.push(() => ref.update(data)), commit: async () => { for (const op of ops) await op(); } };
};

const sent = { sms: [], email: [] };
stubFirestoreSdk();
stub("../src/lib/admin.js", { db: fakeDb, admin: {} });
{ const hooks = require("../src/billing/hooks.js"); hooks.checkCanSend = async () => {}; hooks.checkNotLocked = async () => {}; }
stub("../src/lib/rateLimit.js", { enforceRateLimit: async () => {} });
stub("../src/twilioMessaging.js", { deliverSms: async (sub, { to, message }) => { sent.sms.push({ sub, to, message }); return { sid: "SM1", formattedTo: to, isWhatsApp: false }; } });
stub("../src/mailbox.js", { MAILBOX_SECRETS: [], resolveSendingMailbox: async () => ({ provider: "gmail" }), sendFromMailbox: async (mb, m) => { sent.email.push(m); return { from: "owner@x.com", provider: "gmail" }; } });

const engine = require("../src/automation/engine");
const runner = require("../src/automation/runner");
const jobs = require("../src/automation/opportunityJobs");
const T = engine.TRIGGER_TYPES;

const STAGES = [{ id: "st1", name: "New" }, { id: "st2", name: "Qualified" }, { id: "st3", name: "Proposal" }];

function seed() {
  store.clear();
  sent.sms.length = 0; sent.email.length = 0;
  store.set("SubAccount/s1", { agency_id: "ag1", name: "Sub One", business_currency: "inr" });
  store.set("Users/owner", { email: "owner@x.com", status: "active", agency_id: "ag1", role: "agency_owner" });
  store.set("Users/u1", { email: "pat@x.com", display_name: "Pat Lee", status: "active", agency_id: "ag1", role: "staff", assigned_subaccounts: ["s1"] });
  store.set("Users/u2", { email: "sam@x.com", first_name: "Sam", last_name: "Roy", status: "active", agency_id: "ag1", role: "staff", assigned_subaccounts: ["s1"] });
  store.set("Users/gone", { email: "gone@x.com", status: "active", agency_id: "ag1", role: "staff", assigned_subaccounts: [] });
  store.set("Contact/c1", { sub_account_id: "s1", first_name: "Jane", last_name: "Roe", email: "jane@x.com", phone: "+15551230000", tags: [], status: "lead", assigned_to: "pat@x.com" });
  store.set("Pipeline/p1", { sub_account_id: "s1", name: "Sales", stages: STAGES });
  store.set("Pipeline/p2", { sub_account_id: "s1", name: "Renewals", stages: [{ id: "st1", name: "Due" }, { id: "st2", name: "Renewed" }] });
  store.set("Snippet/t1", { sub_account_id: "s1", body: "{{opportunity.name}} in {{opportunity.pipeline}} ({{opportunity.stage}}) worth {{opportunity.value}} owned by {{opportunity.owner}}" });
}
const wf = (over = {}) => ({ id: "w1", sub_account_id: "s1", name: "WF", status: "active", owner_uid: "owner", settings: { allow_reenrollment: true }, triggers: [{ id: "t", type: "contact_created", config: {} }], steps: [], ...over });
const putWf = (w) => store.set(`Automation/${w.id}`, w);
const created = () => ({ subAccountId: "s1", contactId: "c1", collection: "Contact", type: "contact_created", payload: {} });
const deals = () => [...store.entries()].filter(([k]) => k.startsWith("Deal/")).map(([k, v]) => ({ id: k.split("/")[1], ...v }));
const run = (id) => store.get(`AutomationRun/${id}`);
const step = (type, config) => ({ id: `s_${type}`, kind: "action", type, config });

// ---- engine: deal events ----------------------------------------------------

test("deal events: created / imported / migrated / deleted, and bookkeeping-only writes fire nothing", () => {
  const base = { sub_account_id: "s1", contact_id: "c1", pipeline_id: "p1", stage: "New", stage_id: "st1", status: "open", title: "Deal" };
  assert.deepStrictEqual(engine.detectDealEvents("d1", null, base).map((e) => e.type), [T.OPPORTUNITY_CREATED]);
  assert.deepStrictEqual(engine.detectDealEvents("d1", null, { ...base, skip_automation: true, import_batch_id: "b1" }), []);
  assert.deepStrictEqual(engine.detectDealEvents("d1", null, { ...base, migrated_from: "Opportunity" }), []);
  // a later edit of an imported deal triggers as usual
  assert.ok(engine.detectDealEvents("d1", { ...base, skip_automation: true }, { ...base, skip_automation: true, value: 5 }).length > 0);

  const del = engine.detectDealEvents("d1", base, null);
  assert.deepStrictEqual(del.map((e) => e.type), [T.OPPORTUNITY_DELETED]);
  assert.strictEqual(del[0].contactId, "c1");
  assert.deepStrictEqual(del[0].payload, { pipeline_id: "p1", stage: "New", stage_id: "st1", status: "open", title: "Deal" });

  const book = { ...base, contact_name: "New Name", contact_email: "n@x.com", contact_deleted: true, updated_at: "2026-11-01", stale_notified_for: { w1: "x" }, last_stage_change: "2026-11-02" };
  assert.deepStrictEqual(engine.detectDealEvents("d1", base, book), []);
});

test("deal events: owner, value, custom fields, pipeline moves with shared stage ids", () => {
  const base = { sub_account_id: "s1", contact_id: "c1", pipeline_id: "p1", stage: "New", stage_id: "st1", status: "open", value: 10 };
  const assigned = engine.detectDealEvents("d1", base, { ...base, owner_id: "u1", owner_name: "Pat" });
  assert.deepStrictEqual(assigned.map((e) => e.type), [T.OPPORTUNITY_ASSIGNED, T.OPPORTUNITY_CHANGED]);
  assert.deepStrictEqual(assigned[0].payload, { from_owner_id: "", owner_id: "u1", owner_name: "Pat", pipeline_id: "p1" });
  assert.deepStrictEqual(assigned[1].payload.fields, ["owner"]);
  // legacy assigned_to counts as the owner; clearing the owner is a change but not an "assigned" event
  assert.deepStrictEqual(engine.detectDealEvents("d1", { ...base, assigned_to: "u1" }, { ...base, owner_id: "u1" }), []);
  assert.deepStrictEqual(engine.detectDealEvents("d1", { ...base, owner_id: "u1" }, { ...base, owner_id: null }).map((e) => e.type), [T.OPPORTUNITY_CHANGED]);

  const changed = engine.detectDealEvents("d1", { ...base, custom_fields: { a: 1 } }, { ...base, value: "25", custom_fields: { a: 2, b: "x" }, tags: ["VIP"] });
  assert.deepStrictEqual(changed.map((e) => e.type), [T.OPPORTUNITY_CHANGED]);
  assert.deepStrictEqual(changed[0].payload.fields, ["value", "tags", "custom_fields.a", "custom_fields.b"]);

  // p1/st1 -> p2/st1: same stage id, other pipeline = a stage change
  const moved = engine.detectDealEvents("d1", base, { ...base, pipeline_id: "p2", stage: "Due" });
  assert.deepStrictEqual(moved.map((e) => e.type), [T.OPPORTUNITY_STAGE_CHANGED, T.OPPORTUNITY_CHANGED]);
  assert.deepStrictEqual(moved[0].payload, { from: "New", from_stage_id: "st1", from_pipeline_id: "p1", pipeline_id: "p2", stage: "Due", stage_id: "st1" });
  assert.deepStrictEqual(moved[1].payload.fields, ["stage", "pipeline"]);
  // status backfill (none -> open) is not a status change
  const { status: _s, ...noStatus } = base;
  assert.deepStrictEqual(engine.detectDealEvents("d1", noStatus, base), []);
  const won = engine.detectDealEvents("d1", base, { ...base, status: "won" });
  assert.deepStrictEqual(won[0].payload, { from: "open", status: "won", pipeline_id: "p1" });
});

test("loop guard: workflow writes name their workflow and hop count; long chains stop; people's saves are not workflow writes", () => {
  const base = { sub_account_id: "s1", contact_id: "c1", pipeline_id: "p1", stage: "New", stage_id: "st1", status: "open" };
  const meta = (hops, extra = {}) => ({ automation_meta: { last_run_id: "r1", write_id: `w${hops}`, automation_id: "wfA", hops, updated_at: `2026-11-0${hops}T00:00:00Z`, ...extra } });
  const byWf = engine.detectDealEvents("d1", base, { ...base, stage: "Qualified", stage_id: "st2", ...meta(1) });
  assert.ok(byWf.length && byWf.every((e) => e.sourceAutomationId === "wfA" && e.hops === 1));
  // same run writing the deal again still counts as the workflow
  const again = engine.detectDealEvents("d1", { ...base, ...meta(1) }, { ...base, status: "won", ...meta(2) });
  assert.ok(again.length && again.every((e) => e.sourceAutomationId === "wfA" && e.hops === 2));
  assert.deepStrictEqual(engine.detectDealEvents("d1", { ...base, ...meta(4) }, { ...base, status: "won", ...meta(engine.MAX_AUTOMATION_HOPS) }), []);
  // a person editing a deal a workflow wrote earlier: a normal write (hops 0, no source)
  const user = engine.detectDealEvents("d1", { ...base, ...meta(3) }, { ...base, status: "lost", ...meta(3) });
  assert.ok(user.length && user.every((e) => e.sourceAutomationId === null && e.hops === 0));
  // a workflow's own delete (stamped "deleting" first)
  const del = engine.detectDealEvents("d1", { ...base, ...meta(2, { deleting: true }) }, null);
  assert.strictEqual(del[0].sourceAutomationId, "wfA");
  assert.strictEqual(del[0].hops, 2);
  // contacts: a second stamped write by the same run is still a workflow write
  const c = { sub_account_id: "s1", tags: ["a"], automation_meta: { last_run_id: "r1", write_id: "x1", updated_at: "2026-11-01T00:00:00.001Z" } };
  assert.deepStrictEqual(engine.detectContactEvents("c1", c, { ...c, tags: ["a", "b"], automation_meta: { last_run_id: "r1", write_id: "x2", updated_at: "2026-11-01T00:00:00.002Z" } }), []);
  assert.strictEqual(engine.detectContactEvents("c1", c, { ...c, tags: ["a", "b"] }).length > 0, true);
});

test("trigger filters: status pipeline, from-stage, changed field, owner, deleted, stale", () => {
  const ev = (type, payload) => ({ type, payload });
  const status = (cfg) => ({ type: T.OPPORTUNITY_STATUS_CHANGED, config: cfg });
  assert.strictEqual(engine.triggerMatches(status({ pipeline_id: "p1", status: "won" }), ev(T.OPPORTUNITY_STATUS_CHANGED, { pipeline_id: "p1", status: "won" })), true);
  assert.strictEqual(engine.triggerMatches(status({ pipeline_id: "p2", status: "won" }), ev(T.OPPORTUNITY_STATUS_CHANGED, { pipeline_id: "p1", status: "won" })), false);

  const stage = (cfg) => ({ type: T.OPPORTUNITY_STAGE_CHANGED, config: cfg });
  const move = (p) => ev(T.OPPORTUNITY_STAGE_CHANGED, { pipeline_id: "p1", from_pipeline_id: "p1", ...p });
  const fromNew = stage({ pipeline_id: "p1", from_stage: "New", from_stage_id: "st1", stage: "Proposal", stage_id: "st3" });
  assert.strictEqual(engine.triggerMatches(fromNew, move({ from: "New", from_stage_id: "st1", stage: "Proposal", stage_id: "st3" })), true);
  assert.strictEqual(engine.triggerMatches(fromNew, move({ from: "Qualified", from_stage_id: "st2", stage: "Proposal", stage_id: "st3" })), false);
  // legacy deal (names only) resolved through the pipeline; renamed from-stage still matches by id
  assert.strictEqual(engine.triggerMatches(fromNew, move({ from: "New", stage: "Proposal" })), true);
  assert.strictEqual(engine.triggerMatches(stage({ from_stage: "new" }), move({ from: "Brand New", from_stage_id: "st1", stage: "X" }), { pipeline: { stages: [{ id: "st1", name: "New" }] } }), true);
  // came from another pipeline whose stage shares the id: not "from New of p1"
  assert.strictEqual(engine.triggerMatches(stage({ pipeline_id: "p1", from_stage: "New", from_stage_id: "st1" }), move({ from_pipeline_id: "p2", from: "Due", from_stage_id: "st1", stage: "New", stage_id: "st1" })), false);

  const changed = (field) => ({ type: T.OPPORTUNITY_CHANGED, config: { field } });
  const ch = ev(T.OPPORTUNITY_CHANGED, { pipeline_id: "p1", fields: ["value", "custom_fields.abc"] });
  assert.strictEqual(engine.triggerMatches(changed(""), ch), true);
  assert.strictEqual(engine.triggerMatches(changed("value"), ch), true);
  assert.strictEqual(engine.triggerMatches(changed("owner"), ch), false);
  assert.strictEqual(engine.triggerMatches(changed("custom_fields"), ch), true);
  assert.strictEqual(engine.triggerMatches(changed("custom_fields.abc"), ch), true);

  assert.strictEqual(engine.triggerMatches({ type: T.OPPORTUNITY_ASSIGNED, config: { owner_id: "u1" } }, ev(T.OPPORTUNITY_ASSIGNED, { owner_id: "u1" })), true);
  assert.strictEqual(engine.triggerMatches({ type: T.OPPORTUNITY_ASSIGNED, config: { owner_id: "u2" } }, ev(T.OPPORTUNITY_ASSIGNED, { owner_id: "u1" })), false);
  assert.strictEqual(engine.triggerMatches({ type: T.OPPORTUNITY_DELETED, config: { pipeline_id: "p2" } }, ev(T.OPPORTUNITY_DELETED, { pipeline_id: "p1" })), false);

  const stale = (cfg) => ({ type: T.OPPORTUNITY_STALE, config: cfg });
  const st = ev(T.OPPORTUNITY_STALE, { pipeline_id: "p1", stage: "Qualified", stage_id: "st2", days_in_stage: 7 });
  assert.strictEqual(engine.triggerMatches(stale({ days: 7 }), st), true);
  assert.strictEqual(engine.triggerMatches(stale({ days: 8 }), st), false);
  assert.strictEqual(engine.triggerMatches(stale({ days: "" }), st), false); // days are required
  assert.strictEqual(engine.triggerMatches(stale({ days: 3, pipeline_id: "p1", stage: "Qualified", stage_id: "st2" }), st), true);
  assert.strictEqual(engine.triggerMatches(stale({ days: 3, pipeline_id: "p1", stage: "New", stage_id: "st1" }), st), false);
});

test("opportunity conditions: status, stage (name or id), pipeline, value, owner, source, tags", () => {
  const ctx = { contact: { tags: ["contact-tag"] }, opportunity: { status: "won", stage: "Proposal", stage_id: "st3", pipeline_id: "p1", value: "1500", owner_id: "u1", source: "Website", tags: ["VIP"] } };
  const ok = (field, operator, value) => engine.evaluateCondition({ field, operator, value }, ctx);
  assert.strictEqual(ok("opportunity.status", "equals", "won"), true);
  assert.strictEqual(ok("opportunity.stage", "equals", "proposal"), true);
  assert.strictEqual(ok("opportunity.stage", "equals", "st3"), true);
  assert.strictEqual(ok("opportunity.stage", "not_equals", "New"), true);
  assert.strictEqual(ok("opportunity.pipeline", "equals", "p1"), true);
  assert.strictEqual(ok("opportunity.value", "greater_than", "1000"), true);
  assert.strictEqual(ok("opportunity.value", "less_than", "1000"), false);
  assert.strictEqual(ok("opportunity.owner", "equals", "u1"), true);
  assert.strictEqual(ok("opportunity.source", "contains", "web"), true);
  assert.strictEqual(ok("opportunity.tags", "has_tag", "vip"), true);
  assert.strictEqual(ok("opportunity.tags", "has_tag", "contact-tag"), false);
  assert.strictEqual(ok("contact.tags", "has_tag", "contact-tag"), true);
  assert.strictEqual(engine.evaluateCondition({ field: "opportunity.owner", operator: "is_empty" }, { opportunity: { assigned_to: "u9" } }), false);
  assert.strictEqual(engine.evaluateCondition({ field: "opportunity.status", operator: "equals", value: "open" }, { opportunity: null }), false);
  // status defaults to open
  assert.strictEqual(engine.evaluateCondition({ field: "opportunity.status", operator: "equals", value: "open" }, { opportunity: {} }), true);
});

test("stale helpers and which workflows need a contact / read the opportunity", () => {
  const now = Date.parse("2026-11-16T12:00:00Z");
  const deal = { sub_account_id: "s1", pipeline_id: "p1", stage_id: "st2", stage: "Qualified", status: "open", last_stage_change: "2026-11-06T13:00:00Z" };
  assert.strictEqual(engine.daysInStage(deal, now), 9);
  assert.strictEqual(engine.daysInStage({ created_at: "2026-11-15T12:00:00Z" }, now), 1);
  assert.strictEqual(engine.daysInStage({}, now), 0);
  assert.strictEqual(engine.staleMarker(deal), "p1:st2:2026-11-06T13:00:00Z");
  assert.strictEqual(engine.staleOpportunityEvent("d1", { ...deal, status: "won" }, now), null);
  assert.strictEqual(engine.staleOpportunityEvent("d1", deal, now).payload.days_in_stage, 9);

  const contactless = { steps: [{ id: "a", kind: "action", type: "assign_opportunity_user" }, { id: "w", kind: "wait" }, { id: "i", kind: "if_else", branches: [{ id: "b", steps: [{ id: "f", kind: "action", type: "add_opportunity_followers" }] }], else_steps: [] }] };
  assert.strictEqual(engine.workflowNeedsContact(contactless), false);
  assert.strictEqual(engine.workflowNeedsContact({ steps: [...contactless.steps, { id: "s", kind: "action", type: "send_sms" }] }), true);
  assert.strictEqual(engine.workflowNeedsContact({ steps: [{ id: "i", kind: "if_else", branches: [{ id: "b", steps: [] }], else_steps: [{ id: "t", kind: "action", type: "add_tag" }] }] }), true);
  assert.strictEqual(engine.usesOpportunity({ steps: [{ id: "i", kind: "if_else", branches: [{ id: "b", conditions: [{ field: "opportunity.status" }], steps: [] }] }] }), true);
  assert.strictEqual(engine.usesOpportunity({ triggers: [{ type: "contact_created", conditions: [{ field: "contact.status" }] }], steps: [] }), false);
});

// ---- runner: Create / update opportunity ------------------------------------

test("create opportunity: stage by id, dealWriteFields fields, sub-account currency, owner, source, stamp", async () => {
  seed();
  putWf(wf({ steps: [step("create_update_opportunity", { v: 2, pipeline_id: "p1", stage_id: "st2", stage: "Old name", title: "Deal for {{first_name}}", value: "750", status: "", source: "Workflow", owner: "u1" })] }));
  await runner.processEvents([created()], "cr1");
  const [d] = deals();
  assert.strictEqual(d.title, "Deal for Jane");
  assert.strictEqual(d.stage_id, "st2");
  assert.strictEqual(d.stage, "Qualified");
  assert.strictEqual(d.status, "open");
  assert.strictEqual(d.value, 750);
  assert.strictEqual(d.currency, "INR");
  assert.strictEqual(d.probability, null);
  assert.strictEqual(d.agency_id, "ag1");
  assert.strictEqual(d.source, "Workflow");
  assert.strictEqual(d.owner_id, "u1");
  assert.strictEqual(d.owner_name, "Pat Lee");
  assert.ok(d.last_stage_change && d.last_status_change && d.created_at && d.updated_at);
  assert.strictEqual(d.won_at, null);
  assert.strictEqual(d.created_by_automation_id, "w1");
  assert.strictEqual(d.automation_meta.automation_id, "w1");
  assert.strictEqual(d.automation_meta.hops, 1);
  assert.strictEqual(d.contact_name, "Jane Roe");
});

test("update opportunity: finds the deal in any status, renames, moves, sets lost reason; backward moves can be blocked", async () => {
  seed();
  store.set("Deal/d1", { sub_account_id: "s1", contact_id: "c1", pipeline_id: "p1", stage: "Proposal", stage_id: "st3", status: "won", title: "Old", value: 100, updated_at: "2026-11-01" });
  store.set("Deal/dOther", { sub_account_id: "s1", contact_id: "c1", pipeline_id: "p2", stage: "Due", stage_id: "st1", status: "open", title: "Renewal" });
  putWf(wf({ steps: [step("create_update_opportunity", { v: 2, pipeline_id: "p1", stage_id: "st1", title: "Renamed {{last_name}}", status: "lost", lost_reason: "Price", allow_backward: false, owner: "contact_owner" })] }));
  await runner.processEvents([created()], "up1");
  let d = store.get("Deal/d1");
  assert.strictEqual(deals().length, 2); // updated, not duplicated
  assert.strictEqual(d.stage_id, "st3"); // moving back to "New" is off
  assert.match(run("up1_0_w1").steps[0].message, /Kept in "Proposal"/);
  assert.strictEqual(d.title, "Renamed Roe");
  assert.strictEqual(d.status, "lost");
  assert.strictEqual(d.lost_reason, "Price");
  assert.ok(d.lost_at && d.last_status_change);
  assert.strictEqual(d.won_at, null);
  assert.strictEqual(d.owner_id, "u1"); // the contact's assigned user (stored as an email on the contact)
  assert.strictEqual(store.get("Deal/dOther").stage, "Due");

  // backward allowed (default): moves and records the stage change; reopening clears the lost reason
  putWf(wf({ steps: [step("create_update_opportunity", { v: 2, pipeline_id: "p1", stage_id: "st1", status: "open" })] }));
  await runner.processEvents([created()], "up2");
  d = store.get("Deal/d1");
  assert.strictEqual(d.stage, "New");
  assert.strictEqual(d.stage_id, "st1");
  assert.strictEqual(d.status, "open");
  assert.strictEqual(d.lost_reason, null);
  assert.strictEqual(d.title, "Renamed Roe"); // no name in the step: kept
});

test("legacy step (no v:2): only an open deal is updated; a stage name still works and gets its stage_id", async () => {
  seed();
  store.set("Deal/won", { sub_account_id: "s1", contact_id: "c1", pipeline_id: "p1", stage: "Proposal", stage_id: "st3", status: "won", title: "Closed" });
  putWf(wf({ steps: [step("create_update_opportunity", { pipeline_id: "p1", stage: "Qualified", title: "{{full_name}}", value: "", status: "open", allow_duplicate: false })] }));
  await runner.processEvents([created()], "lg1");
  assert.strictEqual(deals().length, 2); // the won deal is left alone, a new one is created
  const fresh = deals().find((x) => x.id !== "won");
  assert.strictEqual(fresh.stage_id, "st2");
  assert.strictEqual(fresh.title, "Jane Roe");
  assert.strictEqual(store.get("Deal/won").status, "won");
});

// ---- runner: remove / assign / followers ------------------------------------

test("remove opportunity deletes the contact's deals in the chosen pipeline (or all), stamping them first", async () => {
  seed();
  store.set("Deal/a", { sub_account_id: "s1", contact_id: "c1", pipeline_id: "p1", status: "open" });
  store.set("Deal/b", { sub_account_id: "s1", contact_id: "c1", pipeline_id: "p2", status: "won" });
  store.set("Deal/c", { sub_account_id: "s1", contact_id: "cX", pipeline_id: "p1", status: "open" });
  const writes = [];
  const realDoc = fakeDb.collection;
  fakeDb.collection = (coll) => {
    const c = realDoc(coll);
    if (coll !== "Deal") return c;
    return { ...c, doc: (id) => { const r = c.doc(id); return { ...r, update: async (u) => { writes.push(["update", id, u]); return r.update(u); }, delete: async () => { writes.push(["delete", id]); return r.delete(); } }; } };
  };
  try {
    putWf(wf({ steps: [step("remove_opportunity", { pipeline_id: "p1" })] }));
    await runner.processEvents([created()], "rm1");
    assert.deepStrictEqual(deals().map((d) => d.id).sort(), ["b", "c"]);
    assert.deepStrictEqual(writes.map((w) => w.slice(0, 2)), [["update", "a"], ["delete", "a"]]);
    assert.strictEqual(writes[0][2].automation_meta.deleting, true);
    assert.strictEqual(writes[0][2].automation_meta.automation_id, "w1");
    putWf(wf({ steps: [step("remove_opportunity", { pipeline_id: "all" })] }));
    await runner.processEvents([created()], "rm2");
    assert.deepStrictEqual(deals().map((d) => d.id), ["c"]);
  } finally {
    fakeDb.collection = realDoc;
  }
});

test("assign user / followers act on the triggering opportunity, else the contact's open ones", async () => {
  seed();
  store.set("Deal/d1", { sub_account_id: "s1", contact_id: "c1", pipeline_id: "p1", stage: "New", stage_id: "st1", status: "open", title: "One" });
  store.set("Deal/d2", { sub_account_id: "s1", contact_id: "c1", pipeline_id: "p2", stage: "Due", stage_id: "st1", status: "open", title: "Two", owner_id: "u2" });
  store.set("Deal/d3", { sub_account_id: "s1", contact_id: "c1", pipeline_id: "p1", status: "won", title: "Closed" });
  // contact trigger, any pipeline, only unassigned
  putWf(wf({ steps: [step("assign_opportunity_user", { user: "u1", only_unassigned: true })] }));
  await runner.processEvents([created()], "as1");
  assert.strictEqual(store.get("Deal/d1").owner_id, "u1");
  assert.strictEqual(store.get("Deal/d1").owner_name, "Pat Lee");
  assert.strictEqual(store.get("Deal/d2").owner_id, "u2");
  assert.strictEqual(store.get("Deal/d3").owner_id, undefined);
  // a former team member is refused
  putWf(wf({ steps: [step("assign_opportunity_user", { user: "gone" })] }));
  await runner.processEvents([created()], "as2");
  assert.match(run("as2_0_w1").steps[0].message, /no longer on this sub-account's team/);

  // deal trigger: only that deal; followers added then removed
  const dealEvent = { subAccountId: "s1", contactId: "c1", collection: "Deal", recordId: "d2", type: T.OPPORTUNITY_CREATED, payload: { pipeline_id: "p2" }, record: { id: "d2", ...store.get("Deal/d2") } };
  putWf(wf({ triggers: [{ id: "t", type: T.OPPORTUNITY_CREATED, config: {} }], steps: [step("add_opportunity_followers", { users: ["u1", "gone", "u2"] })] }));
  await runner.processEvents([dealEvent], "fo1");
  assert.deepStrictEqual(store.get("Deal/d2").follower_ids, ["u1", "u2"]);
  assert.deepStrictEqual(store.get("Deal/d2").follower_names, ["Pat Lee", "Sam Roy"]);
  assert.strictEqual(store.get("Deal/d1").follower_ids, undefined);
  putWf(wf({ triggers: [{ id: "t", type: T.OPPORTUNITY_CREATED, config: {} }], steps: [step("remove_opportunity_followers", { users: ["u1"] })] }));
  await runner.processEvents([dealEvent], "fo2");
  assert.deepStrictEqual(store.get("Deal/d2").follower_ids, ["u2"]);
  assert.deepStrictEqual(store.get("Deal/d2").follower_names, ["Sam Roy"]);
});

// ---- runner: loop guard, deals without a contact, merge tags, conditions ------

test("a workflow's own deal write never re-triggers it (other workflows still run); created_by only blocks the create", async () => {
  seed();
  store.set("Deal/d1", { sub_account_id: "s1", contact_id: "c1", pipeline_id: "p1", stage: "Qualified", stage_id: "st2", status: "open", created_by_automation_id: "w1" });
  const tag = (t) => [step("add_tag", { tag: t })];
  putWf(wf({ id: "w1", triggers: [{ id: "t", type: T.OPPORTUNITY_STAGE_CHANGED, config: {} }], steps: tag("w1") }));
  putWf(wf({ id: "w2", triggers: [{ id: "t", type: T.OPPORTUNITY_STAGE_CHANGED, config: {} }], steps: tag("w2") }));
  const moved = (extra) => ({ subAccountId: "s1", contactId: "c1", collection: "Deal", recordId: "d1", type: T.OPPORTUNITY_STAGE_CHANGED, payload: { pipeline_id: "p1", stage: "Qualified", stage_id: "st2" }, record: { id: "d1", ...store.get("Deal/d1") }, ...extra });
  const byW1 = await runner.processEvents([moved({ sourceAutomationId: "w1", hops: 1 })], "lp1");
  assert.deepStrictEqual(byW1.map((r) => r.automationId), ["w2"]);
  assert.strictEqual(run("lp1_0_w2").hops, 1);
  // a person moving the deal w1 created: w1 runs too
  const byUser = await runner.processEvents([moved({})], "lp2");
  assert.deepStrictEqual(byUser.map((r) => r.automationId).sort(), ["w1", "w2"]);
  // the hop count carries into the next deal write
  putWf(wf({ id: "w2", triggers: [{ id: "t", type: T.OPPORTUNITY_STAGE_CHANGED, config: {} }], steps: [step("create_update_opportunity", { v: 2, pipeline_id: "p1", stage_id: "st3" })] }));
  await runner.processEvents([moved({ sourceAutomationId: "w1", hops: 2 })], "lp3");
  assert.strictEqual(store.get("Deal/d1").automation_meta.hops, 3);
  assert.strictEqual(store.get("Deal/d1").automation_meta.automation_id, "w2");
});

test("a deal without a contact skips contact-based workflows with a logged reason; opportunity-only workflows run", async () => {
  seed();
  store.set("Deal/n1", { sub_account_id: "s1", contact_id: null, pipeline_id: "p1", stage: "New", stage_id: "st1", status: "open", title: "Walk-in" });
  const ev = { subAccountId: "s1", contactId: null, collection: "Deal", recordId: "n1", type: T.OPPORTUNITY_CREATED, payload: { pipeline_id: "p1" }, record: { id: "n1", ...store.get("Deal/n1") } };
  putWf(wf({ id: "wc", triggers: [{ id: "t", type: T.OPPORTUNITY_CREATED, config: {} }], steps: [step("send_sms", { template_id: "t1" })] }));
  putWf(wf({ id: "wo", triggers: [{ id: "t", type: T.OPPORTUNITY_CREATED, config: {} }], steps: [step("assign_opportunity_user", { user: "u2" })] }));
  const res = await runner.processEvents([ev], "nc1");
  assert.deepStrictEqual(res.map((r) => r.automationId), ["wo"]);
  assert.strictEqual(run("nc1_0_wc").status, "skipped");
  assert.strictEqual(run("nc1_0_wc").skip_reason, "no_contact");
  assert.match(run("nc1_0_wc").steps[0].message, /has no contact/);
  assert.strictEqual(sent.sms.length, 0);
  assert.strictEqual(store.get("Automation/wc").enrolled_total, undefined); // not counted as an enrollment
  assert.strictEqual(store.get("Deal/n1").owner_id, "u2");
  // a deleted contact counts as no contact
  const gone = { ...ev, contactId: "deleted", record: { ...ev.record, contact_id: "deleted" } };
  await runner.processEvents([gone], "nc2");
  assert.strictEqual(run("nc2_0_wc").status, "skipped");
});

test("{{opportunity.*}} merge tags: the triggering deal, else the contact's latest one; If/Else reads opportunity fields", async () => {
  seed();
  store.set("Deal/d1", { sub_account_id: "s1", contact_id: "c1", pipeline_id: "p1", stage: "Proposal", stage_id: "st3", status: "open", title: "Big deal", value: 1500, owner_name: "Pat Lee", updated_at: "2026-11-10" });
  store.set("Deal/old", { sub_account_id: "s1", contact_id: "c1", pipeline_id: "p2", stage: "Due", status: "open", title: "Older", value: 5, updated_at: "2026-01-01" });
  const ifWon = { id: "if", kind: "if_else", branches: [{ id: "b1", name: "Big", match: "all", conditions: [{ field: "opportunity.value", operator: "greater_than", value: "1000" }], steps: [step("send_sms", { template_id: "t1" })] }], else_steps: [step("add_tag", { tag: "small" })] };
  putWf(wf({ steps: [ifWon] }));
  await runner.processEvents([created()], "mt1"); // contact trigger: the latest open deal
  assert.deepStrictEqual(sent.sms.map((m) => m.message), ["Big deal in Sales (Proposal) worth 1500 owned by Pat Lee"]);

  const ev = { subAccountId: "s1", contactId: "c1", collection: "Deal", recordId: "old", type: T.OPPORTUNITY_CREATED, payload: { pipeline_id: "p2" }, record: { id: "old", ...store.get("Deal/old") } };
  putWf(wf({ triggers: [{ id: "t", type: T.OPPORTUNITY_CREATED, config: {} }], steps: [ifWon] }));
  await runner.processEvents([ev], "mt2"); // deal trigger: that deal (value 5 -> else branch)
  assert.deepStrictEqual(store.get("Contact/c1").tags, ["small"]);
  assert.strictEqual(sent.sms.length, 1);

  // a created opportunity becomes the run's opportunity for later steps
  sent.sms.length = 0;
  putWf(wf({ steps: [step("create_update_opportunity", { v: 2, pipeline_id: "p2", stage_id: "st2", title: "Renewal {{first_name}}", value: 42, allow_duplicate: true }), step("send_sms", { template_id: "t1" })] }));
  await runner.processEvents([created()], "mt3");
  assert.deepStrictEqual(sent.sms.map((m) => m.message), ["Renewal Jane in Renewals (Renewed) worth 42 owned by"]); // SMS text is trimmed
});

// ---- jobs: stale sweep, contact -> deal copies -----------------------------

test("stale sweep fires once per deal per stage entry, honours days / pipeline / stage, and re-fires after a stage change", async () => {
  seed();
  const now = new Date("2026-11-16T04:00:00Z");
  const daysAgo = (n) => new Date(now.getTime() - n * 86400000).toISOString();
  store.set("Deal/old", { sub_account_id: "s1", contact_id: "c1", pipeline_id: "p1", stage: "Qualified", stage_id: "st2", status: "open", last_stage_change: daysAgo(10) });
  store.set("Deal/young", { sub_account_id: "s1", contact_id: "c1", pipeline_id: "p1", stage: "Qualified", stage_id: "st2", status: "open", last_stage_change: daysAgo(2) });
  store.set("Deal/otherStage", { sub_account_id: "s1", contact_id: "c1", pipeline_id: "p1", stage: "New", stage_id: "st1", status: "open", last_stage_change: daysAgo(30) });
  store.set("Deal/won", { sub_account_id: "s1", contact_id: "c1", pipeline_id: "p1", stage: "Qualified", stage_id: "st2", status: "won", last_stage_change: daysAgo(30) });
  const staleWf = (id, days) => wf({ id, trigger_types: [T.OPPORTUNITY_STALE], triggers: [{ id: "t", type: T.OPPORTUNITY_STALE, config: { days, pipeline_id: "p1", stage: "Qualified", stage_id: "st2" } }], steps: [step("add_tag", { tag: id })] });
  putWf(staleWf("w7", 7));
  putWf(staleWf("w14", 14));
  const r1 = await jobs.sweepStaleOpportunities({ now });
  assert.strictEqual(r1.fired, 1);
  assert.deepStrictEqual(store.get("Contact/c1").tags, ["w7"]);
  const marker = engine.staleMarker(store.get("Deal/old"));
  assert.deepStrictEqual(store.get("Deal/old").stale_notified_for, { w7: marker });
  assert.strictEqual(store.get("Deal/young").stale_notified_for, undefined);
  assert.strictEqual(store.get("Deal/otherStage").stale_notified_for, undefined);

  // next day: nothing new
  assert.strictEqual((await jobs.sweepStaleOpportunities({ now: new Date(now.getTime() + 86400000) })).fired, 0);
  // 14 days in: the second workflow fires, the first does not repeat
  assert.strictEqual((await jobs.sweepStaleOpportunities({ now: new Date(now.getTime() + 4 * 86400000) })).fired, 1);
  assert.deepStrictEqual(Object.keys(store.get("Deal/old").stale_notified_for).sort(), ["w14", "w7"]);
  // re-entering the stage starts over
  store.set("Deal/old", { ...store.get("Deal/old"), last_stage_change: daysAgo(8) });
  assert.strictEqual((await jobs.sweepStaleOpportunities({ now })).fired, 1);
});

test("contact -> deal copies: changed name / email / phone / company follow; deleted contacts flag their deals", async () => {
  seed();
  const before = { sub_account_id: "s1", first_name: "Jane", last_name: "Roe", email: "jane@x.com", phone: "1", company: "Acme" };
  assert.strictEqual(jobs.contactDealPatch(null, before), null);
  assert.strictEqual(jobs.contactDealPatch(before, { ...before, tags: ["x"], status: "customer" }), null);
  assert.deepStrictEqual(jobs.contactDealPatch(before, { ...before, last_name: "Doe", company: "" }), { contact_name: "Jane Doe", contact_company: null });
  assert.deepStrictEqual(jobs.contactDealPatch(before, null), { contact_deleted: true });

  store.set("Deal/d1", { sub_account_id: "s1", contact_id: "c1", contact_name: "Jane Roe", contact_email: "jane@x.com", updated_at: "2026-01-01" });
  store.set("Deal/d2", { sub_account_id: "s1", contact_id: "c1", contact_name: "Jane Roe" });
  store.set("Deal/dX", { sub_account_id: "s2", contact_id: "c1", contact_name: "Other tenant" });
  store.set("Deal/dY", { sub_account_id: "s1", contact_id: "c9", contact_name: "Someone" });
  assert.strictEqual(await jobs.syncContactToDeals("c1", before, { ...before, first_name: "Janet", email: "janet@x.com" }), 2);
  assert.strictEqual(store.get("Deal/d1").contact_name, "Janet Roe");
  assert.strictEqual(store.get("Deal/d1").contact_email, "janet@x.com");
  assert.strictEqual(store.get("Deal/d1").updated_at, "2026-01-01"); // a copy refresh is not an edit
  assert.strictEqual(store.get("Deal/d2").contact_name, "Janet Roe");
  assert.strictEqual(store.get("Deal/dX").contact_name, "Other tenant");
  assert.strictEqual(store.get("Deal/dY").contact_name, "Someone");
  // these writes never fire workflows
  assert.deepStrictEqual(engine.detectDealEvents("d1", { sub_account_id: "s1", contact_id: "c1", contact_name: "Jane Roe" }, { sub_account_id: "s1", contact_id: "c1", contact_name: "Janet Roe", contact_deleted: true }), []);

  assert.strictEqual(await jobs.syncContactToDeals("c1", before, null), 2);
  assert.strictEqual(store.get("Deal/d1").contact_deleted, true);
  assert.ok(store.has("Deal/d1")); // kept
  assert.strictEqual(store.get("Deal/dX").contact_deleted, undefined);
});
