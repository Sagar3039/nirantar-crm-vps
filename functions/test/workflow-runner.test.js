/**
 * End-to-end tests of the workflow runner against an in-memory Firestore:
 * enrollment, Wait steps + resume, If/Else branching, stop-on-response,
 * re-enrollment, idempotency, tenant isolation, SSRF guard.
 */
const test = require("node:test");
const assert = require("node:assert");
const path = require("node:path");

// ---- tiny in-memory Firestore ----
const store = new Map(); // "Coll/id" -> data
const INC = Symbol("inc");
const FieldValue = { increment: (n) => ({ [INC]: n }) };
function applyUpdate(cur, upd) {
  const out = { ...cur };
  for (const [k, v] of Object.entries(upd)) out[k] = v && typeof v === "object" && v[INC] !== undefined ? (Number(out[k]) || 0) + v[INC] : v;
  return out;
}
function docRef(coll, id) {
  const key = `${coll}/${id}`;
  return {
    id,
    async get() { const d = store.get(key); return { id, exists: store.has(key), data: () => (d ? JSON.parse(JSON.stringify(d)) : undefined), ref: docRef(coll, id) }; },
    async set(data) { store.set(key, JSON.parse(JSON.stringify(data))); },
    async create(data) { if (store.has(key)) { const e = new Error("already exists"); e.code = 6; throw e; } store.set(key, JSON.parse(JSON.stringify(data))); },
    async update(upd) { if (!store.has(key)) throw new Error("not found"); store.set(key, applyUpdate(store.get(key), upd)); },
    async delete() { store.delete(key); },
  };
}
function query(coll, filters = [], lim = Infinity) {
  return {
    where: (f, op, v) => query(coll, [...filters, [f, op, v]], lim),
    limit: (n) => query(coll, filters, n),
    async get() {
      const docs = [];
      for (const [key, data] of store) {
        if (!key.startsWith(`${coll}/`)) continue;
        const ok = filters.every(([f, op, v]) => {
          const x = data[f];
          if (op === "==") return x === v;
          if (op === "<=") return x !== undefined && x !== null && x <= v;
          if (op === "<") return x !== undefined && x !== null && x < v;
          if (op === "array-contains") return Array.isArray(x) && x.includes(v);
          return false;
        });
        if (ok) docs.push({ id: key.split("/")[1], data: () => JSON.parse(JSON.stringify(data)), ref: docRef(coll, key.split("/")[1]) });
      }
      const sliced = docs.slice(0, lim);
      return { docs: sliced, empty: !sliced.length, size: sliced.length };
    },
  };
}
const fakeDb = {
  collection: (coll) => ({
    doc: (id) => docRef(coll, id === undefined ? `auto_${Math.random().toString(36).slice(2, 10)}` : id),
    where: (...a) => query(coll).where(...a),
    async add(data) { const id = `auto_${store.size}_${Math.random().toString(36).slice(2, 8)}`; store.set(`${coll}/${id}`, JSON.parse(JSON.stringify(data))); return { id }; },
  }),
  async runTransaction(fn) {
    return fn({ get: (ref) => ref.get(), update: (ref, upd) => ref.update(upd), set: (ref, data) => ref.set(data), delete: (ref) => ref.delete() });
  },
};

// ---- stub heavy modules before loading the runner ----
const sent = { sms: [], email: [], webhooks: [] };
function stub(rel, exports_) {
  const abs = require.resolve(path.join(__dirname, rel));
  require.cache[abs] = { id: abs, filename: abs, loaded: true, exports: exports_ };
}
stub("../src/lib/admin.js", { db: fakeDb, admin: {} });
// These agencies have no billing set up; the send gates (lock / wallet) are covered in billing.test.js.
{ const hooks = require("../src/billing/hooks.js"); hooks.checkCanSend = async () => {}; hooks.checkNotLocked = async () => {}; }
require.cache[require.resolve("firebase-admin/firestore")] = { id: "x", filename: "x", loaded: true, exports: { FieldValue } };
stub("../src/lib/rateLimit.js", { enforceRateLimit: async () => {} });
stub("../src/twilioMessaging.js", { deliverSms: async (sub, { to, message }) => { sent.sms.push({ sub, to, message }); return { sid: "SM1", formattedTo: to, isWhatsApp: false }; } });
const mailboxState = { connected: true };
stub("../src/mailbox.js", {
  MAILBOX_SECRETS: [],
  resolveSendingMailbox: async () => (mailboxState.connected ? { provider: "gmail" } : null),
  sendFromMailbox: async (mb, m) => { sent.email.push(m); return { from: "owner@x.com", provider: "gmail" }; },
});
// The sub-account's email service (lib/emailSender.js), and sendEmailInternal on top of it.
const emailService = require("./helpers/fakeSender").fakeSender();
stub("../src/email.js", {
  sendEmailInternal: async (m) => { sent.email.push({ ...m, via: "service" }); return { success: true, id: "ses1", provider: "ses", from: m.from || "team@subone.com" }; },
});

const runner = require("../src/automation/runner");
const engine = require("../src/automation/engine");

function reset() {
  store.clear(); sent.sms.length = 0; sent.email.length = 0;
  mailboxState.connected = true;
  emailService.reset();
}
function seed() {
  reset();
  store.set("SubAccount/s1", { agency_id: "ag1", name: "Sub One" });
  store.set("Users/owner", { email: "owner@x.com", status: "active", agency_id: "ag1", role: "agency_owner", is_agency_owner: true });
  store.set("Contact/c1", { sub_account_id: "s1", first_name: "Jane", last_name: "Roe", email: "jane@x.com", phone: "+15551230000", tags: [], status: "lead" });
  store.set("Contact/other", { sub_account_id: "s2", first_name: "Eve", phone: "+15559990000", tags: [] });
  store.set("Snippet/t1", { sub_account_id: "s1", body: "Hi {{first_name}}!" });
  store.set("Snippet/foreign", { sub_account_id: "s2", body: "nope" });
}
const wf = (over = {}) => ({
  id: "w1", sub_account_id: "s1", name: "WF", status: "active", owner_uid: "owner",
  triggers: [{ id: "t", type: "contact_created", config: {} }],
  steps: [],
  ...over,
});
const created = (contactId = "c1", subAccountId = "s1") => ({ subAccountId, contactId, collection: "Contact", type: "contact_created", payload: {} });
const putWf = (w) => store.set(`Automation/${w.id}`, w);
const getRun = (id) => store.get(`AutomationRun/${id}`);
const runsOf = () => [...store.entries()].filter(([k]) => k.startsWith("AutomationRun/")).map(([k, v]) => ({ id: k.split("/")[1], ...v }));

test("linear workflow: tag then SMS runs end to end and counts enrollment", async () => {
  seed();
  putWf(wf({ steps: [
    { id: "a1", kind: "action", type: "add_tag", config: { tag: "welcome" } },
    { id: "a2", kind: "action", type: "send_sms", config: { template_id: "t1" } },
  ] }));
  const res = await runner.processEvents([created()], "ev1");
  assert.deepStrictEqual(res.map((r) => r.status), ["success"]);
  assert.deepStrictEqual(store.get("Contact/c1").tags, ["welcome"]);
  assert.strictEqual(sent.sms[0].message, "Hi Jane!");
  const a = store.get("Automation/w1");
  assert.strictEqual(a.enrolled_total, 1);
  assert.strictEqual(a.enrolled_active, 0);
});

test("Wait step parks the contact, resume_at is respected, then continues", async () => {
  seed();
  putWf(wf({ steps: [
    { id: "a1", kind: "action", type: "add_tag", config: { tag: "step1" } },
    { id: "w", kind: "wait", config: { amount: 2, unit: "hours" } },
    { id: "a2", kind: "action", type: "add_tag", config: { tag: "after-wait" } },
  ] }));
  const res = await runner.processEvents([created()], "ev2");
  assert.deepStrictEqual(res.map((r) => r.status), ["waiting"]);
  const run = getRun("ev2_0_w1");
  assert.strictEqual(run.status, "waiting");
  assert.strictEqual(run.current_node_id, "a2");
  assert.deepStrictEqual(store.get("Contact/c1").tags, ["step1"]);
  assert.strictEqual(store.get("Automation/w1").enrolled_active, 1);

  // not due yet
  assert.deepStrictEqual(await runner.resumeDueRuns(), { resumed: 0, stale: 0 });

  // make it due
  store.set("AutomationRun/ev2_0_w1", { ...run, resume_at: new Date(Date.now() - 1000).toISOString() });
  const out = await runner.resumeDueRuns();
  assert.strictEqual(out.resumed, 1);
  assert.strictEqual(getRun("ev2_0_w1").status, "success");
  assert.deepStrictEqual(store.get("Contact/c1").tags.sort(), ["after-wait", "step1"]);
  assert.strictEqual(store.get("Automation/w1").enrolled_active, 0);
  assert.strictEqual(store.get("Automation/w1").run_count, 1);

  // a second sweep must not run it again
  assert.strictEqual((await runner.resumeDueRuns()).resumed, 0);
});

test("If/Else sends contacts down the right branch and rejoins", async () => {
  seed();
  putWf(wf({ steps: [
    { id: "ie", kind: "if_else", name: "VIP?", branches: [
      { id: "b1", name: "Has VIP tag", match: "all", conditions: [{ field: "contact.tags", operator: "has_tag", value: "vip" }], steps: [{ id: "vipTag", kind: "action", type: "add_tag", config: { tag: "vip-seen" } }] },
    ], else_steps: [{ id: "elseTag", kind: "action", type: "add_tag", config: { tag: "regular" } }] },
    { id: "after", kind: "action", type: "add_tag", config: { tag: "done" } },
  ] }));

  await runner.processEvents([created()], "ev3");
  assert.deepStrictEqual(store.get("Contact/c1").tags.sort(), ["done", "regular"]);

  seed();
  store.set("Contact/c1", { ...store.get("Contact/c1"), tags: ["vip"] });
  putWf(wf({ steps: [
    { id: "ie", kind: "if_else", branches: [
      { id: "b1", name: "VIP", match: "all", conditions: [{ field: "contact.tags", operator: "has_tag", value: "vip" }], steps: [{ id: "vipTag", kind: "action", type: "add_tag", config: { tag: "vip-seen" } }] },
    ], else_steps: [{ id: "elseTag", kind: "action", type: "add_tag", config: { tag: "regular" } }] },
    { id: "after", kind: "action", type: "add_tag", config: { tag: "done" } },
  ] }));
  await runner.processEvents([created()], "ev3b");
  assert.deepStrictEqual(store.get("Contact/c1").tags.sort(), ["done", "vip", "vip-seen"]);
});

test("If/Else after an action sees the tag that action just added", async () => {
  seed();
  putWf(wf({ steps: [
    { id: "a", kind: "action", type: "add_tag", config: { tag: "hot" } },
    { id: "ie", kind: "if_else", branches: [{ id: "b", name: "hot", match: "all", conditions: [{ field: "contact.tags", operator: "has_tag", value: "hot" }], steps: [{ id: "x", kind: "action", type: "add_tag", config: { tag: "followed-up" } }] }], else_steps: [] },
  ] }));
  await runner.processEvents([created()], "ev4");
  assert.ok(store.get("Contact/c1").tags.includes("followed-up"));
});

test("failed step is logged, later steps still run, status is partial", async () => {
  seed();
  putWf(wf({ steps: [
    { id: "bad", kind: "action", type: "send_sms", config: { template_id: "foreign" } }, // other tenant's template
    { id: "ok", kind: "action", type: "add_tag", config: { tag: "ran" } },
  ] }));
  const [r] = await runner.processEvents([created()], "ev5");
  assert.strictEqual(r.status, "partial");
  assert.strictEqual(sent.sms.length, 0);
  assert.match(getRun("ev5_0_w1").steps[0].message, /not found in this sub-account/);
});

test("duplicate event delivery does not enroll or send twice", async () => {
  seed();
  putWf(wf({ steps: [{ id: "s", kind: "action", type: "send_sms", config: { template_id: "t1" } }] }));
  await runner.processEvents([created()], "ev6");
  await runner.processEvents([created()], "ev6");
  assert.strictEqual(sent.sms.length, 1);
  assert.strictEqual(store.get("Automation/w1").enrolled_total, 1);
});

test("allow_reenrollment=false enrolls a contact only once", async () => {
  seed();
  putWf(wf({ settings: { allow_reenrollment: false }, steps: [{ id: "s", kind: "action", type: "add_tag", config: { tag: "x" } }] }));
  await runner.processEvents([created()], "evA");
  await runner.processEvents([created()], "evB");
  assert.strictEqual(runsOf().length, 1);

  seed();
  putWf(wf({ settings: { allow_reenrollment: true }, steps: [{ id: "s", kind: "action", type: "add_tag", config: { tag: "x" } }] }));
  await runner.processEvents([created()], "evA");
  await runner.processEvents([created()], "evB");
  assert.strictEqual(runsOf().length, 2);
});

test("stop on response removes waiting contacts when they reply", async () => {
  seed();
  putWf(wf({ settings: { stop_on_response: true }, steps: [
    { id: "m", kind: "action", type: "send_sms", config: { template_id: "t1" } },
    { id: "w", kind: "wait", config: { amount: 1, unit: "days" } },
    { id: "s", kind: "action", type: "add_tag", config: { tag: "should-not-happen" } },
  ] }));
  await runner.processEvents([created()], "ev7");
  assert.strictEqual(store.get("Automation/w1").enrolled_active, 1);
  await runner.processEvents([{ subAccountId: "s1", contactId: "c1", collection: "Activity", type: "inbound_message_received", payload: { channel: "sms" } }], "ev7b");
  assert.strictEqual(getRun("ev7_0_w1").status, "stopped");
  assert.strictEqual(store.get("Automation/w1").enrolled_active, 0);
  assert.strictEqual((await runner.resumeDueRuns()).resumed, 0);
  assert.ok(!store.get("Contact/c1").tags.includes("should-not-happen"));

  // without the setting, a reply does NOT stop the contact
  seed();
  putWf(wf({ steps: [{ id: "w", kind: "wait", config: { amount: 1, unit: "days" } }, { id: "s", kind: "action", type: "add_tag", config: { tag: "x" } }] }));
  await runner.processEvents([created()], "ev8");
  await runner.processEvents([{ subAccountId: "s1", contactId: "c1", collection: "Activity", type: "inbound_message_received", payload: { channel: "sms" } }], "ev8b");
  assert.strictEqual(getRun("ev8_0_w1").status, "waiting");
});

test("unpublishing while a contact waits stops the enrollment at resume time", async () => {
  seed();
  putWf(wf({ steps: [{ id: "w", kind: "wait", config: { amount: 1, unit: "minutes" } }, { id: "s", kind: "action", type: "add_tag", config: { tag: "x" } }] }));
  await runner.processEvents([created()], "ev9");
  const run = getRun("ev9_0_w1");
  store.set("AutomationRun/ev9_0_w1", { ...run, resume_at: new Date(Date.now() - 1).toISOString() });
  store.set("Automation/w1", { ...store.get("Automation/w1"), status: "draft" });
  await runner.resumeDueRuns();
  assert.strictEqual(getRun("ev9_0_w1").status, "stopped");
  assert.deepStrictEqual(store.get("Contact/c1").tags, []);
});

test("draft workflows never run and events never cross tenants", async () => {
  seed();
  putWf(wf({ status: "draft", steps: [{ id: "s", kind: "action", type: "add_tag", config: { tag: "x" } }] }));
  assert.deepStrictEqual(await runner.processEvents([created()], "ev10"), []);

  putWf(wf({ steps: [{ id: "s", kind: "action", type: "add_tag", config: { tag: "x" } }] }));
  // event for sub-account s2 must not trigger s1's workflow
  assert.deepStrictEqual(await runner.processEvents([created("other", "s2")], "ev11"), []);
  // event in s1 pointing at a contact from s2 gets no contact -> step fails, s2 contact untouched
  await runner.processEvents([created("other", "s1")], "ev12");
  assert.deepStrictEqual(store.get("Contact/other").tags, []);
});

test("per-trigger filters: tag trigger only fires for the configured tag", async () => {
  seed();
  putWf(wf({ triggers: [{ id: "t", type: "tag_added", config: { tag: "hot" } }], steps: [{ id: "s", kind: "action", type: "add_tag", config: { tag: "reacted" } }] }));
  const ev = (tag) => ({ subAccountId: "s1", contactId: "c1", collection: "Contact", type: "tag_added", payload: { tag } });
  assert.deepStrictEqual(await runner.processEvents([ev("cold")], "ev13"), []);
  assert.strictEqual((await runner.processEvents([ev("hot")], "ev14")).length, 1);
});

test("multiple triggers and trigger-level conditions", async () => {
  seed();
  putWf(wf({
    triggers: [
      { id: "t1", type: "contact_created", config: {}, conditions: [{ field: "contact.status", operator: "equals", value: "customer" }] },
      { id: "t2", type: "appointment_created", config: {} },
    ],
    steps: [{ id: "s", kind: "action", type: "add_tag", config: { tag: "hit" } }],
  }));
  assert.deepStrictEqual(await runner.processEvents([created()], "ev15"), []); // status is "lead" -> filtered out
  const appt = { subAccountId: "s1", contactId: "c1", collection: "Appointment", recordId: "ap1", type: "appointment_created", payload: {}, record: { id: "ap1", status: "scheduled" } };
  assert.strictEqual((await runner.processEvents([appt], "ev16")).length, 1);
});

test("legacy workflows (single trigger + flat actions) still run", async () => {
  seed();
  putWf({ id: "w1", sub_account_id: "s1", name: "old", status: "active", owner_uid: "owner", trigger: { type: "contact_created", config: {} }, conditions: [], actions: [{ type: "add_tag", config: { tag: "legacy" } }] });
  const [r] = await runner.processEvents([created()], "ev17");
  assert.strictEqual(r.status, "success");
  assert.deepStrictEqual(store.get("Contact/c1").tags, ["legacy"]);
});

test("onlyAutomationId restricts matching (inbound webhook)", async () => {
  seed();
  putWf(wf({ id: "w1", steps: [{ id: "s", kind: "action", type: "add_tag", config: { tag: "one" } }] }));
  putWf(wf({ id: "w2", steps: [{ id: "s", kind: "action", type: "add_tag", config: { tag: "two" } }] }));
  await runner.processEvents([created()], "ev18", { onlyAutomationId: "w2" });
  assert.deepStrictEqual(store.get("Contact/c1").tags, ["two"]);
});

test("create_task writes a real Task activity for the contact", async () => {
  seed();
  putWf(wf({ steps: [{ id: "s", kind: "action", type: "create_task", config: { title: "Call {{first_name}}", due_in_days: 2 } }] }));
  await runner.processEvents([created()], "ev19");
  const task = [...store.entries()].find(([k, v]) => k.startsWith("Activity/") && v.type === "task")[1];
  assert.strictEqual(task.title, "Call Jane");
  assert.strictEqual(task.contact_id, "c1");
  assert.strictEqual(task.sub_account_id, "s1");
  assert.match(task.due_date, /^\d{4}-\d{2}-\d{2}$/);
});

test("custom webhook refuses private / internal addresses", async () => {
  seed();
  putWf(wf({ steps: [
    { id: "a", kind: "action", type: "custom_webhook", config: { url: "http://169.254.169.254/latest/meta-data" } },
    { id: "b", kind: "action", type: "custom_webhook", config: { url: "http://127.0.0.1:8080/x" } },
    { id: "c", kind: "action", type: "custom_webhook", config: { url: "ftp://example.com" } },
  ] }));
  const [r] = await runner.processEvents([created()], "ev20");
  assert.strictEqual(r.status, "failed");
  const steps = getRun("ev20_0_w1").steps;
  assert.match(steps[0].message, /private or internal/);
  assert.match(steps[1].message, /private or internal/);
  assert.match(steps[2].message, /http/);
  assert.ok(runner.isPrivateAddress("10.1.2.3") && runner.isPrivateAddress("192.168.0.1") && runner.isPrivateAddress("::1") && !runner.isPrivateAddress("8.8.8.8"));
});

test("deleting a step while a contact waits ends the enrollment cleanly", async () => {
  seed();
  putWf(wf({ steps: [{ id: "w", kind: "wait", config: { amount: 1, unit: "minutes" } }, { id: "gone", kind: "action", type: "add_tag", config: { tag: "x" } }] }));
  await runner.processEvents([created()], "ev21");
  const run = getRun("ev21_0_w1");
  store.set("AutomationRun/ev21_0_w1", { ...run, resume_at: new Date(Date.now() - 1).toISOString() });
  store.set("Automation/w1", { ...store.get("Automation/w1"), steps: [{ id: "w", kind: "wait", config: { amount: 1, unit: "minutes" } }] });
  await runner.resumeDueRuns();
  assert.ok(["skipped", "success"].includes(getRun("ev21_0_w1").status));
  assert.strictEqual(store.get("Automation/w1").enrolled_active, 0);
});

test("engine helpers: compileProgram links branches, birthday logic, wait math", () => {
  const p = engine.compileProgram([
    { id: "a", kind: "action", type: "add_tag", config: {} },
    { id: "ie", kind: "if_else", branches: [{ id: "b", name: "B", conditions: [], steps: [{ id: "x", kind: "action", type: "add_tag", config: {} }] }], else_steps: [] },
    { id: "z", kind: "action", type: "add_tag", config: {} },
  ]);
  assert.strictEqual(p.startId, "a");
  assert.strictEqual(p.nodes.a.next, "ie");
  assert.strictEqual(p.nodes.ie.branchNext.b, "x");
  assert.strictEqual(p.nodes.x.next, "z"); // branch rejoins main line
  assert.strictEqual(p.nodes.ie.elseNext, "z"); // empty else skips straight to the rejoin
  assert.strictEqual(p.nodes.z.next, null);
  assert.throws(() => engine.compileProgram([{ id: "d", kind: "action" }, { id: "d", kind: "action" }]), /Duplicate/);

  const t0 = Date.UTC(2026, 0, 1);
  assert.strictEqual(engine.computeResumeAt({ amount: 90, unit: "minutes" }, t0), new Date(t0 + 90 * 60000).toISOString());
  assert.throws(() => engine.computeResumeAt({ amount: 0, unit: "days" }), /amount/);
  assert.throws(() => engine.computeResumeAt({ amount: 1, unit: "fortnights" }), /unit/);

  assert.ok(engine.isBirthdayToday("1990-10-23", new Date(Date.UTC(2026, 9, 23))));
  assert.ok(!engine.isBirthdayToday("1990-10-24", new Date(Date.UTC(2026, 9, 23))));
  assert.ok(engine.isBirthdayToday("2000-02-29", new Date(Date.UTC(2027, 1, 28)))); // non-leap year
  assert.ok(!engine.isBirthdayToday("", new Date()));
});

test("Do Not Disturb blocks SMS and email but not other steps", async () => {
  seed();
  store.set("Template/x", {});
  store.set("EmailTemplate/e1", { sub_account_id: "s1", subject: "Hello", body: "Body" });
  store.set("Contact/c1", { ...store.get("Contact/c1"), dnd_settings: { all: false, sms: true, email: true } });
  putWf(wf({ steps: [
    { id: "a", kind: "action", type: "send_sms", config: { template_id: "t1" } },
    { id: "b", kind: "action", type: "send_email", config: { template_id: "e1" } },
    { id: "c", kind: "action", type: "add_tag", config: { tag: "still-tagged" } },
  ] }));
  const [r] = await runner.processEvents([created()], "evDnd");
  assert.strictEqual(r.status, "partial");
  assert.strictEqual(sent.sms.length, 0);
  assert.strictEqual(sent.email.length, 0);
  assert.deepStrictEqual(store.get("Contact/c1").tags, ["still-tagged"]);

  // DND "all" also blocks
  store.set("Contact/c1", { ...store.get("Contact/c1"), tags: [], dnd_settings: { all: true } });
  await runner.processEvents([created()], "evDnd2");
  assert.strictEqual(sent.sms.length, 0);
});

test("email step sends through the owner's mailbox when allowed", async () => {
  seed();
  store.set("EmailTemplate/e1", { sub_account_id: "s1", subject: "Hello {{first_name}}", body: "Body" });
  putWf(wf({ steps: [{ id: "b", kind: "action", type: "send_email", config: { template_id: "e1" } }] }));
  const [r] = await runner.processEvents([created()], "evMail");
  assert.strictEqual(r.status, "success");
  assert.strictEqual(sent.email[0].subject, "Hello Jane");
  assert.strictEqual(sent.email[0].to, "jane@x.com");
});

// ---- HighLevel parity: re-entry, reply waits, time window, Go To, CRM actions ----

const dueNow = (id) => store.set(`AutomationRun/${id}`, { ...getRun(id), resume_at: new Date(Date.now() - 1000).toISOString() });

test("a contact cannot be in the same workflow twice at once, even with re-entry allowed", async () => {
  seed();
  putWf(wf({ settings: { allow_reenrollment: true }, steps: [{ id: "w", kind: "wait", config: { amount: 1, unit: "days" } }] }));
  await runner.processEvents([created()], "r1");
  await runner.processEvents([created()], "r2"); // still waiting from r1
  assert.strictEqual(runsOf().length, 1);
  dueNow("r1_0_w1");
  await runner.resumeDueRuns(); // finished
  await runner.processEvents([created()], "r3"); // finished -> may enter again
  assert.strictEqual(runsOf().length, 2);
});

test("allow_reenrollment=false: appointment triggers still allow repeat entries", async () => {
  seed();
  putWf(wf({ settings: { allow_reenrollment: false }, triggers: [{ id: "t", type: "appointment_created", config: {} }], steps: [{ id: "s", kind: "action", type: "add_tag", config: { tag: "x" } }] }));
  const ev = (id) => ({ subAccountId: "s1", contactId: "c1", collection: "Appointment", recordId: id, type: "appointment_created", payload: {}, record: { id, status: "scheduled" } });
  await runner.processEvents([ev("a1")], "ap1");
  await runner.processEvents([ev("a2")], "ap2");
  assert.strictEqual(runsOf().length, 2);
});

test("stop on response only removes contacts the workflow actually texted", async () => {
  seed();
  putWf(wf({ settings: { stop_on_response: true }, steps: [{ id: "w", kind: "wait", config: { amount: 1, unit: "days" } }, { id: "s", kind: "action", type: "add_tag", config: { tag: "x" } }] }));
  await runner.processEvents([created()], "so1");
  await runner.processEvents([{ subAccountId: "s1", contactId: "c1", collection: "Activity", type: "inbound_message_received", payload: { channel: "sms" } }], "so1b");
  assert.strictEqual(getRun("so1_0_w1").status, "waiting"); // never texted -> a reply is unrelated
});

test("Wait for reply: replied continues early, silence times out, If/Else can tell them apart", async () => {
  const build = () => wf({ steps: [
    { id: "w", kind: "wait", config: { mode: "reply", amount: 2, unit: "hours" } },
    { id: "ie", kind: "if_else", branches: [{ id: "b", name: "Replied", match: "all", conditions: [{ field: "workflow.last_wait_result", operator: "equals", value: "replied" }], steps: [{ id: "yes", kind: "action", type: "add_tag", config: { tag: "replied" } }] }], else_steps: [{ id: "no", kind: "action", type: "add_tag", config: { tag: "no-reply" } }] },
  ] });
  // replied
  seed(); putWf(build());
  await runner.processEvents([created()], "wr1");
  assert.strictEqual(getRun("wr1_0_w1").wait_for_reply, true);
  await runner.processEvents([{ subAccountId: "s1", contactId: "c1", collection: "Activity", type: "inbound_message_received", payload: { channel: "sms" } }], "wr1b");
  await runner.resumeDueRuns();
  assert.deepStrictEqual(store.get("Contact/c1").tags, ["replied"]);
  // timeout
  seed(); putWf(build());
  await runner.processEvents([created()], "wr2");
  dueNow("wr2_0_w1");
  await runner.resumeDueRuns();
  assert.deepStrictEqual(store.get("Contact/c1").tags, ["no-reply"]);
});

test("Wait until a date resumes at that moment; past dates continue immediately", () => {
  const future = new Date(Date.now() + 3 * 86400000).toISOString();
  assert.strictEqual(engine.computeResumeAt({ mode: "until", until: future }), future);
  assert.ok(Date.parse(engine.computeResumeAt({ mode: "until", until: "2000-01-01T00:00:00Z" })) <= Date.now() + 1000);
  assert.throws(() => engine.computeResumeAt({ mode: "until", until: "nope" }), /valid date/);
});

test("time window holds actions outside business hours and releases them inside", async () => {
  seed();
  const today = new Date().getUTCDay();
  const closed = { enabled: true, timezone: "UTC", start: "00:00", end: "23:59", days: [(today + 3) % 7] };
  putWf(wf({ settings: { time_window: closed }, steps: [{ id: "s", kind: "action", type: "add_tag", config: { tag: "sent" } }] }));
  await runner.processEvents([created()], "tw1");
  const run = getRun("tw1_0_w1");
  assert.strictEqual(run.status, "waiting");
  assert.strictEqual(run.current_node_id, "s");
  assert.ok(Date.parse(run.resume_at) > Date.now());
  assert.deepStrictEqual(store.get("Contact/c1").tags, []);
  // window opens (now allowed) -> contact continues from the SAME step
  store.set("Automation/w1", { ...store.get("Automation/w1"), settings: { time_window: { ...closed, days: [0, 1, 2, 3, 4, 5, 6] } } });
  dueNow("tw1_0_w1");
  await runner.resumeDueRuns();
  assert.strictEqual(getRun("tw1_0_w1").status, "success");
  assert.deepStrictEqual(store.get("Contact/c1").tags, ["sent"]);
});

test("time window math: weekday / hours / timezone", () => {
  const tw = { enabled: true, days: [1, 2, 3, 4, 5], start: "09:00", end: "18:00", timezone: "Asia/Kolkata" };
  assert.ok(engine.inTimeWindow(tw, Date.UTC(2026, 9, 23, 5, 0))); // Fri 10:30 IST
  assert.ok(!engine.inTimeWindow(tw, Date.UTC(2026, 9, 23, 14, 30))); // Fri 20:00 IST
  assert.strictEqual(engine.nextWindowOpen(tw, Date.UTC(2026, 9, 23, 14, 30)), "2026-10-26T03:30:00.000Z"); // Mon 09:00 IST
  assert.ok(engine.inTimeWindow({ enabled: false }, Date.now()));
  assert.ok(engine.inTimeWindow({ enabled: true, days: [], timezone: "UTC" }, Date.now())); // misconfigured -> never blocks
});

test("Go To jumps back, and loops are capped", async () => {
  seed();
  putWf(wf({ steps: [
    { id: "a", kind: "action", type: "add_tag", config: { tag: "tick" } },
    { id: "g", kind: "go_to", config: { target_step_id: "a" } },
  ] }));
  const [r] = await runner.processEvents([created()], "gt1");
  assert.strictEqual(r.status, "failed");
  assert.match(getRun("gt1_0_w1").steps.at(-1).message, /endless loop/);
  // jump forward past a step
  seed();
  putWf(wf({ steps: [
    { id: "g", kind: "go_to", config: { target_step_id: "z" } },
    { id: "skip", kind: "action", type: "add_tag", config: { tag: "skipped" } },
    { id: "z", kind: "action", type: "add_tag", config: { tag: "landed" } },
  ] }));
  await runner.processEvents([created()], "gt2");
  assert.deepStrictEqual(store.get("Contact/c1").tags, ["landed"]);
});

test("add note, assign / unassign user, DND on and off", async () => {
  seed();
  store.set("Users/priya", { display_name: "Priya Das", email: "priya@x.com", status: "active", agency_id: "ag1", role: "staff", assigned_subaccounts: ["s1"] });
  putWf(wf({ steps: [
    { id: "n", kind: "action", type: "add_note", config: { body: "Welcome {{first_name}}" } },
    { id: "a", kind: "action", type: "assign_user", config: { user: "Priya Das" } }, // a legacy name still resolves to the member
    { id: "d", kind: "action", type: "set_dnd", config: { channel: "sms", enabled: true } },
  ] }));
  const [r] = await runner.processEvents([created()], "crm1");
  assert.strictEqual(r.status, "success");
  const note = [...store.entries()].find(([k, v]) => k.startsWith("Activity/") && v.type === "note")[1];
  assert.strictEqual(note.description, "Welcome Jane");
  assert.strictEqual(note.contact_id, "c1");
  assert.strictEqual(store.get("Contact/c1").assigned_to, "priya", "stored as the member's user id");
  assert.match(getRun("crm1_0_w1").steps[1].message, /Assigned to Priya Das/);
  assert.strictEqual(store.get("Contact/c1").dnd_settings.sms, true);

  // someone who is not on this sub-account's team is never assigned
  seed();
  store.set("Users/stranger", { display_name: "Stranger", email: "s@y.com", status: "active", agency_id: "ag9", role: "staff", assigned_subaccounts: ["s9"] });
  putWf(wf({ steps: [{ id: "a", kind: "action", type: "assign_user", config: { user: "stranger" } }] }));
  const [r0] = await runner.processEvents([created()], "crm0");
  assert.strictEqual(r0.status, "failed");
  assert.match(getRun("crm0_0_w1").steps[0].message, /not an active member/);
  assert.strictEqual(store.get("Contact/c1").assigned_to, undefined);

  seed();
  store.set("Contact/c1", { ...store.get("Contact/c1"), assigned_to: "Priya Das", dnd_settings: { sms: true } });
  putWf(wf({ steps: [{ id: "a", kind: "action", type: "remove_assigned_user", config: {} }, { id: "d", kind: "action", type: "set_dnd", config: { channel: "sms", enabled: false } }] }));
  await runner.processEvents([created()], "crm2");
  assert.strictEqual(store.get("Contact/c1").assigned_to, "");
  assert.strictEqual(store.get("Contact/c1").dnd_settings.sms, false);
});

test("create/update opportunity: creates once, then moves the open deal; validates stage and tenant", async () => {
  seed();
  store.set("Pipeline/p1", { sub_account_id: "s1", name: "Sales", stages: [{ id: "1", name: "Lead In" }, { id: "2", name: "Proposal" }] });
  store.set("Pipeline/pX", { sub_account_id: "s2", name: "Other", stages: [{ id: "1", name: "Lead In" }] });
  putWf(wf({ steps: [{ id: "o", kind: "action", type: "create_update_opportunity", config: { pipeline_id: "p1", stage: "Lead In", title: "Deal for {{first_name}}", value: 500 } }] }));
  await runner.processEvents([created()], "op1");
  const deals = () => [...store.entries()].filter(([k]) => k.startsWith("Deal/")).map(([k, v]) => ({ id: k.split("/")[1], ...v }));
  assert.strictEqual(deals().length, 1);
  assert.strictEqual(deals()[0].title, "Deal for Jane");
  assert.strictEqual(deals()[0].created_by_automation_id, "w1");
  assert.ok(!store.has(`Opportunity/${deals()[0].id}`)); // Deal is the only opportunity collection: no legacy mirror

  putWf(wf({ steps: [{ id: "o", kind: "action", type: "create_update_opportunity", config: { pipeline_id: "p1", stage: "Proposal" } }] }));
  await runner.processEvents([created()], "op2");
  assert.strictEqual(deals().length, 1); // moved, not duplicated
  assert.strictEqual(deals()[0].stage, "Proposal");

  putWf(wf({ steps: [{ id: "o", kind: "action", type: "create_update_opportunity", config: { pipeline_id: "pX", stage: "Lead In" } }] }));
  await runner.processEvents([created()], "op3");
  assert.match(getRun("op3_0_w1").steps[0].message, /not found in this sub-account/);
  putWf(wf({ steps: [{ id: "o", kind: "action", type: "create_update_opportunity", config: { pipeline_id: "p1", stage: "Nope" } }] }));
  await runner.processEvents([created()], "op4");
  assert.match(getRun("op4_0_w1").steps[0].message, /does not exist/);
});

test("a workflow is not re-triggered by the deal / task it created itself", async () => {
  seed();
  store.set("Pipeline/p1", { sub_account_id: "s1", name: "Sales", stages: [{ id: "1", name: "Lead In" }] });
  putWf(wf({ triggers: [{ id: "t", type: "opportunity_created", config: {} }], steps: [{ id: "o", kind: "action", type: "create_update_opportunity", config: { pipeline_id: "p1", stage: "Lead In", allow_duplicate: true } }] }));
  const ev = { subAccountId: "s1", contactId: "c1", collection: "Deal", recordId: "d1", type: "opportunity_created", payload: {}, record: { id: "d1", pipeline_id: "p1", created_by_automation_id: "w1" } };
  assert.deepStrictEqual(await runner.processEvents([ev], "loop1"), []);
});

test("update appointment status uses the triggering appointment, else the latest one", async () => {
  seed();
  store.set("Appointment/a1", { sub_account_id: "s1", contact_id: "c1", title: "Old", start_time: "2026-01-01T10:00:00Z", status: "scheduled" });
  store.set("Appointment/a2", { sub_account_id: "s1", contact_id: "c1", title: "Newer", start_time: "2026-06-01T10:00:00Z", status: "scheduled" });
  putWf(wf({ steps: [{ id: "u", kind: "action", type: "update_appointment_status", config: { status: "confirmed" } }] }));
  await runner.processEvents([created()], "ua1");
  assert.strictEqual(store.get("Appointment/a2").status, "confirmed");
  assert.strictEqual(store.get("Appointment/a1").status, "scheduled");
  putWf(wf({ triggers: [{ id: "t", type: "appointment_created", config: {} }], steps: [{ id: "u", kind: "action", type: "update_appointment_status", config: { status: "cancelled" } }] }));
  await runner.processEvents([{ subAccountId: "s1", contactId: "c1", collection: "Appointment", recordId: "a1", type: "appointment_created", payload: {}, record: store.get("Appointment/a1") }], "ua2");
  assert.strictEqual(store.get("Appointment/a1").status, "cancelled");
});

test("internal notification emails only people with access to this sub-account", async () => {
  seed();
  store.set("Users/rep", { email: "rep@x.com", status: "active", agency_id: "ag1", role: "sub_account_user", assigned_subaccounts: ["s1"] });
  store.set("Users/outsider", { email: "out@y.com", status: "active", agency_id: "ag9", role: "sub_account_user", assigned_subaccounts: ["s7"] });
  putWf(wf({ steps: [{ id: "n", kind: "action", type: "internal_notification", config: { recipients: ["rep@x.com", "out@y.com"], subject: "New lead {{first_name}}", body: "Call {{phone}}" } }] }));
  const [r] = await runner.processEvents([created()], "in1");
  assert.strictEqual(r.status, "success");
  assert.deepStrictEqual(sent.email.map((m) => m.to), ["rep@x.com"]);
  assert.strictEqual(sent.email[0].subject, "New lead Jane");
  const msg = getRun("in1_0_w1").steps[0].message;
  assert.match(msg, /skipped \(no access\): out@y.com/);

  putWf(wf({ steps: [{ id: "n", kind: "action", type: "internal_notification", config: { recipients: ["out@y.com"], subject: "x", body: "y" } }] }));
  const [r2] = await runner.processEvents([created()], "in2");
  assert.strictEqual(r2.status, "failed");
});

test("add to workflow / remove from workflow", async () => {
  seed();
  putWf(wf({ id: "w1", steps: [{ id: "a", kind: "action", type: "add_to_workflow", config: { workflow_id: "w2" } }] }));
  putWf(wf({ id: "w2", name: "Second", triggers: [{ id: "t", type: "tag_added", config: {} }], steps: [{ id: "w", kind: "wait", config: { amount: 1, unit: "days" } }] }));
  await runner.processEvents([created()], "aw1");
  const second = runsOf().find((r) => r.automation_id === "w2");
  assert.ok(second && second.status === "waiting");
  assert.strictEqual(store.get("Automation/w2").enrolled_active, 1);

  // another workflow removes them again
  putWf(wf({ id: "w1", steps: [{ id: "r", kind: "action", type: "remove_from_workflow", config: { workflow_id: "w2" } }] }));
  await runner.processEvents([created()], "aw2");
  assert.strictEqual(runsOf().find((r) => r.automation_id === "w2").status, "stopped");
  assert.strictEqual(store.get("Automation/w2").enrolled_active, 0);

  // draft / foreign targets are refused
  putWf(wf({ id: "w3", status: "draft", triggers: [{ id: "t", type: "tag_added", config: {} }], steps: [] }));
  putWf(wf({ id: "w1", steps: [{ id: "a", kind: "action", type: "add_to_workflow", config: { workflow_id: "w3" } }] }));
  await runner.processEvents([created()], "aw3");
  assert.match(getRun("aw3_0_w1").steps[0].message, /not published/);
});

test("DND and task events are detected; workflow-made tasks do not retrigger", () => {
  const dnd = engine.detectContactEvents("c1", { sub_account_id: "s1", dnd_settings: {} }, { sub_account_id: "s1", dnd_settings: { sms: true } });
  const e = dnd.find((x) => x.type === "contact_dnd");
  assert.deepStrictEqual(e.payload, { channel: "sms", enabled: true });
  assert.ok(!dnd.some((x) => x.type === "contact_updated")); // a DND toggle alone is not a "contact changed"
  assert.ok(engine.triggerMatches({ type: "contact_dnd", config: { channel: "sms", state: "on" } }, e));
  assert.ok(!engine.triggerMatches({ type: "contact_dnd", config: { channel: "email" } }, e));
  assert.ok(!engine.triggerMatches({ type: "contact_dnd", config: { state: "off" } }, e));

  const task = { sub_account_id: "s1", contact_id: "c1", type: "task", status: "pending", title: "Call" };
  assert.deepStrictEqual(engine.detectActivityEvents("t1", null, task).map((x) => x.type), ["task_added"]);
  assert.deepStrictEqual(engine.detectActivityEvents("t1", null, { ...task, automation_id: "w1" }), []);
  assert.deepStrictEqual(engine.detectActivityEvents("t1", task, { ...task, status: "completed" }).map((x) => x.type), ["task_completed"]);
  assert.deepStrictEqual(engine.detectActivityEvents("t1", { ...task, status: "completed" }, { ...task, status: "completed" }), []);
});

test("update contact field refuses an invalid status instead of blanking it", async () => {
  seed();
  putWf(wf({ steps: [
    { id: "a", kind: "action", type: "update_contact_field", config: { field: "status", value: "" } },
    { id: "b", kind: "action", type: "update_contact_field", config: { field: "status", value: "customer" } },
  ] }));
  const [r] = await runner.processEvents([created()], "uf1");
  assert.strictEqual(r.status, "partial");
  assert.match(getRun("uf1_0_w1").steps[0].message, /not a valid contact status/);
  assert.strictEqual(store.get("Contact/c1").status, "customer");
});

// ---- manual enrolment (Conversations bulk bar -> "Add to workflow") ----

const manual = (contactId = "c1", batch = "bulk_1") => store.get(`Contact/${contactId}`) && { id: contactId, ...store.get(`Contact/${contactId}`) };

test("manualEnroll runs a published workflow for a contact even though its trigger is something else", async () => {
  seed();
  putWf(wf({ triggers: [{ id: "t", type: "tag_added", config: {} }], steps: [{ id: "a", kind: "action", type: "add_tag", config: { tag: "from-inbox" } }] }));
  const status = await runner.manualEnroll({ id: "w1", ...store.get("Automation/w1") }, manual(), { id: "s1" }, { batchId: "bulk_1", by: "owner" });
  assert.strictEqual(status, "success");
  assert.deepStrictEqual(store.get("Contact/c1").tags, ["from-inbox"]);
  const run = getRun("bulk_1_c1_w1");
  assert.strictEqual(run.trigger_type, "manual_bulk_enroll");
  assert.strictEqual(run.trigger_payload.added_by, "owner");
  assert.strictEqual(store.get("Automation/w1").enrolled_total, 1);
});

test("manualEnroll never enrolls a contact of another sub-account", async () => {
  seed();
  putWf(wf({ steps: [{ id: "a", kind: "action", type: "add_tag", config: { tag: "x" } }] }));
  const status = await runner.manualEnroll({ id: "w1", ...store.get("Automation/w1") }, { id: "other", ...store.get("Contact/other") }, { id: "s1" }, { batchId: "bulk_2" });
  assert.strictEqual(status, null);
  assert.strictEqual(runsOf().length, 0);
  assert.deepStrictEqual(store.get("Contact/other").tags, []);
});

test("manualEnroll skips a contact that is already waiting in the workflow (no double enrolment)", async () => {
  seed();
  putWf(wf({ steps: [{ id: "w", kind: "wait", config: { amount: 1, unit: "days" } }, { id: "a", kind: "action", type: "add_tag", config: { tag: "done" } }] }));
  const automation = { id: "w1", ...store.get("Automation/w1") };
  assert.strictEqual(await runner.manualEnroll(automation, manual(), { id: "s1" }, { batchId: "bulk_3" }), "waiting");
  assert.strictEqual(await runner.manualEnroll(automation, manual(), { id: "s1" }, { batchId: "bulk_4" }), null);
  assert.strictEqual(runsOf().length, 1);
  assert.strictEqual(store.get("Automation/w1").enrolled_total, 1);
});

test("manualEnroll honours allow_reenrollment=false for contacts that already ran the workflow", async () => {
  seed();
  putWf(wf({ settings: { allow_reenrollment: false }, steps: [{ id: "a", kind: "action", type: "add_tag", config: { tag: "once" } }] }));
  const automation = { id: "w1", ...store.get("Automation/w1") };
  assert.strictEqual(await runner.manualEnroll(automation, manual(), { id: "s1" }, { batchId: "bulk_5" }), "success");
  assert.strictEqual(await runner.manualEnroll(automation, manual(), { id: "s1" }, { batchId: "bulk_6" }), null);
  assert.strictEqual(runsOf().length, 1);
});

test("re-sending the same bulk batch does not enroll twice (idempotent run id)", async () => {
  seed();
  putWf(wf({ settings: { allow_reenrollment: true }, steps: [{ id: "a", kind: "action", type: "add_tag", config: { tag: "x" } }] }));
  const automation = { id: "w1", ...store.get("Automation/w1") };
  await runner.manualEnroll(automation, manual(), { id: "s1" }, { batchId: "bulk_7" });
  assert.strictEqual(await runner.manualEnroll(automation, manual(), { id: "s1" }, { batchId: "bulk_7" }), null);
  assert.strictEqual(runsOf().length, 1);
});

// ---- merge tags, sender fallback, wait relative to an appointment / date field ----

test("workflow SMS / email render custom values, custom fields, location and assigned user; unknown tags are blank", async () => {
  seed();
  store.set("SubAccount/s1", { agency_id: "ag1", name: "Sub One", phone: "+15550001111" });
  store.set("CustomValue/v1", { sub_account_id: "s1", name: "Promo Code", value: "SPRING10" });
  store.set("CustomField/f1", { sub_account_id: "s1", field_name: "Favorite Color", unique_key: "{{contact.favorite_color}}" });
  store.set("Users/rep", { display_name: "Rita Rep", email: "rita@x.com", status: "active", agency_id: "ag1", assigned_subaccounts: ["s1"] });
  store.set("Contact/c1", { ...store.get("Contact/c1"), assigned_to: "rep", custom_fields: { f1: "Teal" } });
  store.set("Snippet/t1", { sub_account_id: "s1", body: "Hi {{first_name}}, {{custom_values.promo_code}} for {{contact.favorite_color}} at {{location.name}} {{location.phone}} - {{user.name}}{{nope}}" });
  store.set("EmailTemplate/e1", { sub_account_id: "s1", subject: "{{location.name}}: {{custom_fields.f1}}", body: "From {{user.first_name}}" });
  putWf(wf({ steps: [
    { id: "a", kind: "action", type: "send_sms", config: { template_id: "t1" } },
    { id: "b", kind: "action", type: "send_email", config: { template_id: "e1" } },
  ] }));
  const [r] = await runner.processEvents([created()], "evMerge");
  assert.strictEqual(r.status, "success");
  assert.strictEqual(sent.sms[0].message, "Hi Jane, SPRING10 for Teal at Sub One +15550001111 - Rita Rep");
  assert.strictEqual(sent.email[0].subject, "Sub One: Teal");
  assert.match(sent.email[0].text, /^From Rita\n\nUnsubscribe: https:\/\/.+\/unsubscribe\//, "tracked like campaigns: unsubscribe link added");
});

test("workflow email without a from name uses the sub-account / agency default sender", async () => {
  seed();
  store.set("EmailTemplate/e1", { sub_account_id: "s1", subject: "Hello", body: "Body" });
  putWf(wf({ steps: [{ id: "b", kind: "action", type: "send_email", config: { template_id: "e1" } }] }));
  await runner.processEvents([created()], "evSender1");
  assert.strictEqual(sent.email[0].fromName, "Sub One Team", "mailbox send uses the configured sender name");

  // no synchronized mailbox: the sub-account's email service carries it
  reset(); seed();
  mailboxState.connected = false;
  store.set("EmailTemplate/e1", { sub_account_id: "s1", subject: "Hello", body: "Body" });
  putWf(wf({ steps: [{ id: "b", kind: "action", type: "send_email", config: { template_id: "e1", from_name: "Promo Desk" } }] }));
  const [r] = await runner.processEvents([created()], "evSender2");
  assert.strictEqual(r.status, "success");
  assert.strictEqual(sent.email[0].via, "service");
  assert.strictEqual(sent.email[0].senderName, "Promo Desk");
  assert.strictEqual(sent.email[0].subAccountId, "s1");
  // SES events find it by its recipient row; its links are tracked by the CRM only; one-click unsubscribe works
  const [rowId, row] = [...store.entries()].find(([k]) => k.startsWith("CampaignRecipient/"));
  assert.deepStrictEqual(sent.email[0].tags, { recipient_id: rowId.split("/")[1] });
  assert.strictEqual(sent.email[0].category, "workflow");
  assert.strictEqual(sent.email[0].disableTracking, true);
  assert.match(sent.email[0].headers["List-Unsubscribe"], /^<https:\/\/.+\/unsubscribe\/[0-9a-f]{36}>$/);
  assert.strictEqual(sent.email[0].headers["List-Unsubscribe-Post"], "List-Unsubscribe=One-Click");
  assert.deepStrictEqual([row.status, row.provider, row.provider_message_id, row.delivered, row.email_account], ["sent", "ses", "ses1", false, "platform"]);
  const act = [...store.entries()].find(([k, v]) => k.startsWith("Activity/") && v.type === "email")[1];
  assert.deepStrictEqual([act.email_provider, act.provider_message_id, act.email_account], ["ses", "ses1", "platform"]);

  // nothing configured anywhere: a clear step failure, nothing sent
  reset(); seed();
  mailboxState.connected = false;
  emailService.set({ ready: false, problem: "Email isn't set up for this account yet." });
  store.set("EmailTemplate/e1", { sub_account_id: "s1", subject: "Hello", body: "Body" });
  putWf(wf({ steps: [{ id: "b", kind: "action", type: "send_email", config: { template_id: "e1" } }] }));
  const [r3] = await runner.processEvents([created()], "evSender3");
  assert.strictEqual(r3.status, "failed");
  assert.strictEqual(sent.email.length, 0);
  assert.match(getRun("evSender3_0_w1").steps[0].message, /no synchronized mailbox, and the sub-account's email service cannot send: Email isn't set up for this account yet\./);
  assert.doesNotMatch(getRun("evSender3_0_w1").steps[0].message, /SendGrid/);
});

test("Wait relative to the appointment start parks until that time; a passed time continues immediately", async () => {
  seed();
  const start = new Date(Date.now() + 3 * 86400000).toISOString();
  store.set("Appointment/ap1", { sub_account_id: "s1", contact_id: "c1", start_time: start, status: "scheduled" });
  putWf(wf({ triggers: [{ id: "t", type: "appointment_created", config: {} }], steps: [
    { id: "w", kind: "wait", config: { mode: "event_time", anchor: "appointment", direction: "before", amount: 1, unit: "days" } },
    { id: "a", kind: "action", type: "add_tag", config: { tag: "reminded" } },
  ] }));
  const ev = { subAccountId: "s1", contactId: "c1", collection: "Appointment", recordId: "ap1", type: "appointment_created", payload: {}, record: { id: "ap1", sub_account_id: "s1", start_time: start, status: "scheduled" } };
  const [r] = await runner.processEvents([ev], "evAp1");
  assert.strictEqual(r.status, "waiting");
  const run = getRun("evAp1_0_w1");
  assert.strictEqual(run.resume_at, new Date(Date.parse(start) - 86400000).toISOString());
  assert.strictEqual(run.current_node_id, "a");

  // 2 days before an appointment that is only 1 hour away: already passed -> continue now
  reset(); seed();
  const soon = new Date(Date.now() + 3600000).toISOString();
  putWf(wf({ triggers: [{ id: "t", type: "appointment_created", config: {} }], steps: [
    { id: "w", kind: "wait", config: { mode: "event_time", anchor: "appointment", direction: "before", amount: 2, unit: "days" } },
    { id: "a", kind: "action", type: "add_tag", config: { tag: "reminded" } },
  ] }));
  const [r2] = await runner.processEvents([{ ...ev, record: { ...ev.record, start_time: soon } }], "evAp2");
  assert.strictEqual(r2.status, "success");
  assert.deepStrictEqual(store.get("Contact/c1").tags, ["reminded"]);

  // no appointment at all (contact trigger): continue now
  reset(); seed();
  putWf(wf({ steps: [
    { id: "w", kind: "wait", config: { mode: "event_time", anchor: "appointment", direction: "after", amount: 1, unit: "hours" } },
    { id: "a", kind: "action", type: "add_tag", config: { tag: "x" } },
  ] }));
  const [r3] = await runner.processEvents([created()], "evAp3");
  assert.strictEqual(r3.status, "success");
});

test("Wait relative to a contact date field uses midnight in the account's time zone", async () => {
  seed();
  store.set("SubAccount/s1", { agency_id: "ag1", name: "Sub One", timezone: "America/New_York" });
  const future = new Date(Date.now() + 10 * 86400000).toISOString().slice(0, 10);
  store.set("Contact/c1", { ...store.get("Contact/c1"), custom_fields: { renew: future } });
  putWf(wf({ steps: [
    { id: "w", kind: "wait", config: { mode: "event_time", anchor: "contact_field", field: "custom_fields.renew", direction: "before", amount: 2, unit: "hours" } },
    { id: "a", kind: "action", type: "add_tag", config: { tag: "x" } },
  ] }));
  const [r] = await runner.processEvents([created()], "evDate");
  assert.strictEqual(r.status, "waiting");
  const midnightNy = runner.parseAnchorDate(future, "America/New_York");
  assert.ok([4, 5].includes((midnightNy - Date.parse(`${future}T00:00:00Z`)) / 3600000), "midnight New York is 4-5h after midnight UTC");
  assert.strictEqual(getRun("evDate_0_w1").resume_at, new Date(midnightNy - 2 * 3600000).toISOString());
});

test("stage trigger saved with stage_id matches a deal event by name through the deal's pipeline (renamed stage)", async () => {
  seed();
  store.set("Pipeline/p1", { sub_account_id: "s1", name: "Sales", stages: [{ id: "st1", name: "Lead In" }, { id: "st2", name: "Proposal Sent" }] });
  putWf(wf({ triggers: [{ id: "t", type: "opportunity_stage_changed", config: { pipeline_id: "p1", stage: "Proposal", stage_id: "st2" } }],
    steps: [{ id: "a", kind: "action", type: "add_tag", config: { tag: "proposal" } }] }));
  const ev = (stage) => ({ subAccountId: "s1", contactId: "c1", collection: "Deal", recordId: "d1", type: "opportunity_stage_changed",
    payload: { pipeline_id: "p1", stage, from: "Lead In" }, record: { id: "d1", sub_account_id: "s1", pipeline_id: "p1", stage } });
  assert.deepStrictEqual(await runner.processEvents([ev("Lead In")], "evStage0"), []);
  const res = await runner.processEvents([ev("Proposal Sent")], "evStage1");
  assert.deepStrictEqual(res.map((r) => r.status), ["success"]);
  assert.deepStrictEqual(store.get("Contact/c1").tags, ["proposal"]);
  // a pipeline of another sub-account is never used
  store.set("Pipeline/p1", { ...store.get("Pipeline/p1"), sub_account_id: "s2" });
  store.set("Contact/c1", { ...store.get("Contact/c1"), tags: [] });
  putWf(wf({ settings: { allow_reenrollment: true }, triggers: [{ id: "t", type: "opportunity_stage_changed", config: { pipeline_id: "p1", stage: "Proposal", stage_id: "st2" } }],
    steps: [{ id: "a", kind: "action", type: "add_tag", config: { tag: "proposal" } }] }));
  assert.deepStrictEqual(await runner.processEvents([ev("Proposal Sent")], "evStage2"), []);
});
