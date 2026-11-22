/**
 * Workflows sweep 2026-11-22 (docs/audit/WORKFLOWS_SWEEP_2026-11-22.md): editing a running workflow (contacts in a
 * Wait), no double send when only the bookkeeping after a send fails, the reply-channel filter of "Wait until the
 * contact replies", task due dates and contact-date waits on the sub-account's calendar (India), overdue reminders
 * for partially paid invoices.
 * Run with: cd functions && node --test test/workflow-sweep-2026-11.test.js
 */
const test = require("node:test");
const assert = require("node:assert");
const path = require("node:path");

// ---- in-memory Firestore (same shape as workflow-engine-reliability.test.js) ----
const store = new Map();
const INC = Symbol("inc");
const FieldValue = { increment: (n) => ({ [INC]: n }), delete: () => ({ del: true }) };
const clone = (v) => JSON.parse(JSON.stringify(v));
function applyUpdate(cur, upd) {
  const out = clone(cur);
  for (const [k, v] of Object.entries(upd)) {
    const parts = k.split(".");
    let t = out;
    for (let i = 0; i < parts.length - 1; i++) { if (!t[parts[i]] || typeof t[parts[i]] !== "object") t[parts[i]] = {}; t = t[parts[i]]; }
    const last = parts[parts.length - 1];
    t[last] = v && typeof v === "object" && v[INC] !== undefined ? (Number(t[last]) || 0) + v[INC] : v === undefined ? undefined : clone(v);
  }
  return out;
}
let autoId = 0;
function snapOf(coll, id) {
  const key = `${coll}/${id}`;
  const d = store.get(key);
  return { id, exists: store.has(key), data: () => (d ? clone(d) : undefined), ref: docRef(coll, id) };
}
function docRef(coll, id) {
  const key = `${coll}/${id}`;
  return {
    id,
    async get() { return snapOf(coll, id); },
    async set(data) { store.set(key, clone(data)); },
    async create(data) { if (store.has(key)) { const e = new Error("already exists"); e.code = 6; throw e; } store.set(key, clone(data)); },
    async update(upd) { if (!store.has(key)) throw new Error(`not found: ${key}`); store.set(key, applyUpdate(store.get(key), upd)); },
    async delete() { store.delete(key); },
  };
}
function query(coll, filters = [], lim = Infinity, after = null) {
  return {
    where: (f, op, v) => query(coll, [...filters, [f, op, v]], lim, after),
    limit: (n) => query(coll, filters, n, after),
    orderBy: () => query(coll, filters, lim, after),
    startAfter: (snap) => query(coll, filters, lim, snap.id),
    select: () => query(coll, filters, lim, after),
    async get() {
      const docs = [];
      const keys = [...store.keys()].filter((k) => k.startsWith(`${coll}/`)).sort();
      for (const key of keys) {
        const data = store.get(key);
        const id = key.slice(coll.length + 1);
        if (after && id <= after) continue;
        const ok = filters.every(([f, op, v]) => {
          const x = data[f];
          if (op === "==") return x === v;
          if (op === "in") return v.includes(x);
          if (op === "<=") return x !== undefined && x !== null && x <= v;
          if (op === "<") return x !== undefined && x !== null && x < v;
          if (op === "array-contains") return Array.isArray(x) && x.includes(v);
          return false;
        });
        if (ok) docs.push(snapOf(coll, id));
      }
      const sliced = docs.slice(0, lim);
      return { docs: sliced, empty: !sliced.length, size: sliced.length };
    },
  };
}
// failAdd[collection] = an error the next add() to that collection throws (once).
const failAdd = {};
const fakeDb = {
  collection: (coll) => ({
    doc: (id) => docRef(coll, id === undefined ? `auto${++autoId}` : id),
    where: (...a) => query(coll).where(...a),
    async add(data) {
      if (failAdd[coll]) { const e = failAdd[coll]; delete failAdd[coll]; throw e; }
      const id = `add${++autoId}`;
      store.set(`${coll}/${id}`, clone(data));
      return { id };
    },
  }),
  runTransaction(fn) {
    const tx = { get: (ref) => ref.get(), update: (ref, u) => ref.update(u), set: (ref, d) => ref.set(d), delete: (ref) => ref.delete() };
    const result = txQueue.then(() => fn(tx));
    txQueue = result.catch(() => null);
    return result;
  },
};
let txQueue = Promise.resolve();

// ---- stubs ----
function stub(rel, exports_) {
  const abs = require.resolve(path.join(__dirname, rel));
  require.cache[abs] = { id: abs, filename: abs, loaded: true, exports: exports_ };
}
const sent = { sms: [], email: [], whatsapp: [] };
stub("../src/lib/admin.js", { db: fakeDb, admin: {} });
require.cache[require.resolve("firebase-admin/firestore")] = { id: "x", filename: "x", loaded: true, exports: { FieldValue } };
{
  const hooks = require("../src/billing/hooks.js");
  hooks.checkCanSend = async () => {};
  hooks.checkNotLocked = async () => {};
  hooks.chargePremiumAction = async () => {};
}
stub("../src/lib/rateLimit.js", { enforceRateLimit: async () => {} });
stub("../src/lib/credentialsStore.js", { getTwilioCredDoc: async () => ({ default_country_code: "91" }), getEmailSettingsDoc: async () => ({}) });
stub("../src/twilioMessaging.js", {
  deliverSms: async (sub, msg) => {
    if (String(msg.to).startsWith("whatsapp:")) sent.whatsapp.push(msg); else sent.sms.push(msg);
    return { sid: `SM${sent.sms.length + sent.whatsapp.length}`, formattedTo: msg.to, isWhatsApp: String(msg.to).startsWith("whatsapp:") };
  },
});
stub("../src/mailbox.js", {
  MAILBOX_SECRETS: [],
  resolveSendingMailbox: async () => ({ provider: "google", email: "owner@x.com" }),
  sendFromMailbox: async (mb, m) => { sent.email.push(m); return { from: "owner@x.com", provider: "google", id: "gm1" }; },
});
stub("../src/email.js", {
  resolveDefaultSender: async () => ({ name: "Sub One Team", email: "team@subone.com", hasSendGrid: true }),
  sendEmailInternal: async (m) => { sent.email.push(m); return { success: true, id: "sg1", from: "team@subone.com" }; },
});

const engine = require("../src/automation/engine");
const runner = require("../src/automation/runner");
const flow = require("../src/automation/actions/flow");
const tasks = require("../src/automation/actions/tasks");
const sweeps = require("../src/automation/sweeps");

// ---- fixtures ----
function reset() {
  store.clear();
  for (const k of Object.keys(failAdd)) delete failAdd[k];
  sent.sms.length = 0; sent.email.length = 0; sent.whatsapp.length = 0;
  store.set("SubAccount/s1", { agency_id: "ag1", name: "Sub One", timezone: "Asia/Kolkata" });
  store.set("Users/owner", { email: "owner@x.com", status: "active", agency_id: "ag1", role: "agency_owner" });
  store.set("Contact/c1", { sub_account_id: "s1", first_name: "Asha", last_name: "Rao", email: "asha@x.com", phone: "+919812345678", tags: [], status: "lead" });
}
const wf = (over = {}) => {
  const w = {
    id: "w1", sub_account_id: "s1", name: "WF", status: "active", owner_uid: "owner",
    triggers: [{ id: "t", type: "contact_created", config: {} }], steps: [], settings: { allow_reenrollment: true }, ...over,
  };
  return { ...w, trigger_types: w.triggers.map((t) => t.type) };
};
const putWf = (w) => store.set(`Automation/${w.id}`, w);
const editSteps = (id, steps) => store.set(`Automation/${id}`, { ...store.get(`Automation/${id}`), steps });
const created = () => ({ subAccountId: "s1", contactId: "c1", collection: "Contact", type: "contact_created", payload: {} });
const getRun = (id) => store.get(`AutomationRun/${id}`);
const dueNow = (id) => store.set(`AutomationRun/${id}`, { ...getRun(id), resume_at: new Date(Date.now() - 1000).toISOString() });
const wait = (id, config = { mode: "duration", amount: 1, unit: "days" }) => ({ id, kind: "wait", config });
const tag = (id, t) => ({ id, kind: "action", type: "add_tag", config: { tag: t } });
const sms = (id, body = "Hi {{first_name}}") => ({ id, kind: "action", type: "send_sms", config: { mode: "inline", body } });

// ---- 1. editing a running workflow: contacts waiting in a Wait ----

test("deleting the step right after a Wait does not drop the contacts waiting there", async () => {
  reset();
  putWf(wf({ steps: [wait("w"), sms("a"), tag("b", "after")] }));
  const [r] = await runner.processEvents([created()], "ed1");
  assert.strictEqual(r.status, "waiting");
  const parked = getRun("ed1_0_w1");
  assert.strictEqual(parked.current_node_id, "a");
  assert.strictEqual(parked.wait_node_id, "w", "the Wait the contact sits in is remembered");

  editSteps("w1", [wait("w"), tag("b", "after")]); // the SMS after the Wait is deleted (and published)
  dueNow("ed1_0_w1");
  await runner.resumeDueRuns();
  const done = getRun("ed1_0_w1");
  assert.strictEqual(done.status, "success", "the contact goes on to what follows the Wait now");
  assert.deepStrictEqual(store.get("Contact/c1").tags, ["after"]);
  assert.strictEqual(sent.sms.length, 0, "the deleted step does not run");
  assert.ok(!done.steps.some((s) => /no longer exists/.test(s.message || "")));
  assert.strictEqual(done.wait_node_id, null);
});

test("a step inserted right after a Wait runs for contacts already waiting (as in HighLevel)", async () => {
  reset();
  putWf(wf({ steps: [wait("w"), tag("b", "later")] }));
  await runner.processEvents([created()], "ed2");
  editSteps("w1", [wait("w"), tag("new", "inserted"), tag("b", "later")]);
  dueNow("ed2_0_w1");
  await runner.resumeDueRuns();
  assert.strictEqual(getRun("ed2_0_w1").status, "success");
  assert.deepStrictEqual(store.get("Contact/c1").tags, ["inserted", "later"]);
});

test("runs parked before wait_node_id existed: the Wait is found in their log when the next step was deleted", async () => {
  reset();
  putWf(wf({ steps: [wait("w"), sms("a"), tag("b", "after")] }));
  await runner.processEvents([created()], "ed3");
  const legacy = { ...getRun("ed3_0_w1") };
  delete legacy.wait_node_id;
  store.set("AutomationRun/ed3_0_w1", legacy);
  editSteps("w1", [wait("w"), tag("b", "after")]);
  dueNow("ed3_0_w1");
  await runner.resumeDueRuns();
  assert.strictEqual(getRun("ed3_0_w1").status, "success");
  assert.deepStrictEqual(store.get("Contact/c1").tags, ["after"]);
});

test("resumePoint: retries / time-window holds keep their step; a deleted Wait falls back to the stored step", () => {
  const program = engine.compileProgram([wait("w"), tag("a", "x"), tag("b", "y")]);
  assert.strictEqual(runner.resumePoint(program, { current_node_id: "a", wait_node_id: "w" }), "a");
  assert.strictEqual(runner.resumePoint(program, { current_node_id: "b", retry: { node_id: "b", attempts: 1 } }), "b", "a retry is not moved");
  const noWait = engine.compileProgram([tag("a", "x"), tag("b", "y")]);
  assert.strictEqual(runner.resumePoint(noWait, { current_node_id: "a", wait_node_id: "w" }), "a", "the Wait itself was deleted");
  // A legacy run parked for a retry on a step that was deleted is never sent back to replay earlier steps.
  const legacyLog = [{ node_id: "w", kind: "wait", status: "waiting" }, { node_id: "w", kind: "info", status: "success" }, { node_id: "gone", kind: "action", status: "retrying" }];
  assert.strictEqual(runner.resumePoint(program, { current_node_id: "gone", steps: legacyLog }), "gone");
  const lastIsWait = engine.compileProgram([wait("w")]);
  assert.strictEqual(runner.resumePoint(lastIsWait, { current_node_id: "a", wait_node_id: "w" }), null, "the Wait is now the last step: the run finishes");
});

// ---- 2. no double send when only the bookkeeping after a send fails ----

const firestoreHiccup = () => Object.assign(new Error("14 UNAVAILABLE: The service is currently unavailable."), { code: 14 });

test("SMS: a Firestore hiccup recording the sent message does not retry the step (no second SMS)", async () => {
  reset();
  putWf(wf({ steps: [sms("s"), tag("after", "done")] }));
  failAdd.Activity = firestoreHiccup();
  const [r] = await runner.processEvents([created()], "ds1");
  assert.strictEqual(r.status, "success", "not parked for a retry");
  const run = getRun("ds1_0_w1");
  assert.strictEqual(run.retry, null);
  assert.strictEqual(sent.sms.length, 1);
  assert.match(run.steps[0].message, /SMS sent to .*could not be added to the conversation history/);
  assert.deepStrictEqual(store.get("Contact/c1").tags, ["done"]);
});

test("email and WhatsApp: the same - sent once, the step succeeds, the log says it was not recorded", async () => {
  reset();
  putWf(wf({ steps: [{ id: "e", kind: "action", type: "send_email", config: { mode: "inline", subject: "Hi", body: "Hello {{first_name}}" } }] }));
  failAdd.Activity = firestoreHiccup();
  const [r] = await runner.processEvents([created()], "ds2");
  assert.strictEqual(r.status, "success");
  assert.strictEqual(sent.email.length, 1);
  assert.match(getRun("ds2_0_w1").steps[0].message, /could not be added/);

  reset();
  putWf(wf({ steps: [{ id: "wa", kind: "action", type: "send_whatsapp", config: { mode: "inline", body: "Hi {{first_name}}" } }] }));
  failAdd.Activity = firestoreHiccup();
  const [r2] = await runner.processEvents([created()], "ds3");
  assert.strictEqual(r2.status, "success");
  assert.strictEqual(sent.whatsapp.length, 1);
  assert.match(getRun("ds3_0_w1").steps[0].message, /WhatsApp message sent.*could not be added/);
});

test("control: when recording works the SMS step log is unchanged", async () => {
  reset();
  putWf(wf({ steps: [sms("s")] }));
  const [r] = await runner.processEvents([created()], "ds4");
  assert.strictEqual(r.status, "success");
  assert.strictEqual(getRun("ds4_0_w1").steps[0].message, "SMS sent to +919812345678.");
});

// ---- 3. "Wait until the contact replies" on a chat channel ----

test("wait for a reply by Facebook / Instagram / website chat keeps its channel (an SMS reply does not end it)", () => {
  for (const channel of ["facebook", "instagram", "live_chat", "sms"]) {
    const we = flow.waitEventOf({ id: "w", kind: "wait", config: { mode: "event", event: "replied", channel } });
    assert.strictEqual(we.channel, channel);
  }
  const fb = flow.waitEventOf({ id: "w", kind: "wait", config: { mode: "event", event: "replied", channel: "facebook" } });
  const reply = (ch) => ({ type: engine.TRIGGER_TYPES.INBOUND_MESSAGE_RECEIVED, payload: { channel: ch, body: "hi" } });
  assert.strictEqual(flow.eventMatchesWait(fb, reply("sms")), false, "an SMS reply does not end a Facebook wait");
  assert.strictEqual(flow.eventMatchesWait(fb, reply("facebook")), true);
  assert.strictEqual(flow.waitEventOf({ id: "w", kind: "wait", config: { mode: "event", event: "replied", channel: "pigeon" } }).channel, "", "unknown = any");
});

// ---- 4. dates on the sub-account's calendar (India) ----

test("Create task 'due in N days' counts days on the sub-account's calendar, not UTC", () => {
  const twoAmIst = Date.parse("2026-11-21T20:30:00Z"); // 22 Nov, 02:00 in India
  assert.strictEqual(tasks.taskDueDate({ due_amount: 1, due_unit: "days" }, twoAmIst, "Asia/Kolkata"), "2026-11-23");
  assert.strictEqual(tasks.taskDueDate({ due_amount: 1, due_unit: "days" }, twoAmIst), "2026-11-22", "no zone: UTC as before");
  assert.strictEqual(tasks.taskDueDate({ due_in_days: 2 }, twoAmIst, "Asia/Kolkata"), "2026-11-24", "older steps (due_in_days) too");
  assert.strictEqual(tasks.taskDueDate({ due_amount: 3, due_unit: "hours" }, twoAmIst, "Asia/Kolkata"), "2026-11-21T23:30:00.000Z", "hours stay an instant");
});

test("Create task in a workflow uses the sub-account's time zone for its due date", async () => {
  reset();
  putWf(wf({ steps: [{ id: "t", kind: "action", type: "create_task", config: { title: "Call {{first_name}}", due_amount: 1, due_unit: "days" } }] }));
  await runner.processEvents([created()], "tk1");
  const task = [...store.entries()].find(([k, v]) => k.startsWith("Activity/") && v.type === "task")[1];
  assert.strictEqual(task.due_date, engine.calendarDateOf(Date.now() + 86400000, "Asia/Kolkata"));
});

test("a Wait relative to a contact date counts from midnight in the sub-account's zone, not the time window's", async () => {
  const run = {
    automation: { sub_account_id: "s1", settings: { time_window: { enabled: false, timezone: "UTC", days: [1], start: "09:00", end: "18:00" } } },
    subAccount: { id: "s1", timezone: "Asia/Kolkata" },
    contact: { id: "c1", custom_fields: { renewal: "2027-01-10" } },
  };
  const out = await runner.computeEventWait(
    { mode: "event_time", anchor: "contact_field", field: "custom_fields.renewal", direction: "before", amount: 0, unit: "hours" },
    run, {}, Date.parse("2026-11-22T00:00:00Z")
  );
  assert.strictEqual(out.resumeAt, "2027-01-09T18:30:00.000Z", "midnight 10 Jan in India");
});

// ---- 5. overdue invoices ----

test("Invoice overdue also fires for a partially paid invoice past its due date", async () => {
  reset();
  putWf(wf({ id: "wo", triggers: [{ id: "to", type: "invoice_overdue", config: { days: 3 } }], steps: [tag("x", "overdue")] }));
  store.set("PayInvoice/i1", { account_id: "s1", customer_email: "asha@x.com", number: "INV-9", total_cents: 5000, status: "partially_paid", due_date: "2026-11-14" });
  store.set("PayInvoice/i2", { account_id: "s1", customer_email: "asha@x.com", number: "INV-10", total_cents: 5000, status: "paid", due_date: "2026-11-01" });
  const res = await sweeps.sweepOverdueInvoices({ now: Date.UTC(2026, 10, 17, 12) });
  assert.deepStrictEqual(res, { fired: 1 });
  const run = [...store.entries()].find(([k]) => k.startsWith("AutomationRun/"))[1];
  assert.strictEqual(run.record_id, "i1");
});
