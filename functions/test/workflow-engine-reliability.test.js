/**
 * Workflow engine reliability / correctness / security (audit round): transient-send retries, contact & appointment
 * write stamps (cross-workflow triggers + loop guard), per-record enrollment, enrollment locks + per-write dedupe,
 * appointment-anchored waits, time budget + queued runs, resume worker batches, SSRF guard (pinned IP, headers, size
 * cap), owner mailbox fallback, transactional stop / wake, STOP never counts as a reply, dry-run test, manual retry,
 * stats / TTL / log trim, unpublish, webhook secrets, birthdays in the sub-account time zone, small engine fixes.
 * Run with: cd functions && node --test test/workflow-engine-reliability.test.js
 */
const test = require("node:test");
const assert = require("node:assert");
const path = require("node:path");
const http = require("node:http");

// ---- in-memory Firestore (where / in / orderBy __name__ / startAfter / select / transactions) ----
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
const fakeDb = {
  collection: (coll) => ({
    doc: (id) => docRef(coll, id === undefined ? `auto${++autoId}` : id),
    where: (...a) => query(coll).where(...a),
    async add(data) { const id = `add${++autoId}`; store.set(`${coll}/${id}`, clone(data)); return { id }; },
  }),
  // Firestore transactions are serializable: one at a time here (a conflicting transaction would be retried).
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
const sent = { sms: [], email: [], meter: [] };
const behave = { smsError: null, smsErrors: [], smsDelay: 0, mailbox: true, emailErrors: [], rateLimited: false };
stub("../src/lib/admin.js", { db: fakeDb, admin: {} });
require.cache[require.resolve("firebase-admin/firestore")] = { id: "x", filename: "x", loaded: true, exports: { FieldValue } };
{
  const hooks = require("../src/billing/hooks.js");
  hooks.checkCanSend = async () => {};
  hooks.checkNotLocked = async () => {};
  hooks.chargePremiumAction = async (sub, ref) => { sent.meter.push(ref); };
}
stub("../src/lib/rateLimit.js", {
  enforceRateLimit: async () => {
    if (behave.rateLimited) { const e = new Error("Too many requests. Please slow down."); e.code = "resource-exhausted"; throw e; }
  },
});
stub("../src/lib/credentialsStore.js", { getTwilioCredDoc: async () => ({ default_country_code: "1" }), getEmailSettingsDoc: async () => ({}) });
stub("../src/twilioMessaging.js", {
  deliverSms: async (sub, msg) => {
    if (behave.smsDelay) await new Promise((r) => setTimeout(r, behave.smsDelay));
    const err = behave.smsErrors.length ? behave.smsErrors.shift() : behave.smsError;
    if (err) throw err;
    sent.sms.push({ sub, ...msg });
    return { sid: `SM${sent.sms.length}`, formattedTo: msg.to, isWhatsApp: false };
  },
});
stub("../src/mailbox.js", {
  MAILBOX_SECRETS: [],
  resolveSendingMailbox: async () => (behave.mailbox ? { provider: "google", email: "owner@x.com" } : null),
  sendFromMailbox: async (mb, m) => { sent.email.push({ ...m, via: "mailbox" }); return { from: "owner@x.com", provider: "google", id: "gm1" }; },
});
const emailService = require("./helpers/fakeSender").fakeSender();
stub("../src/email.js", {
  sendEmailInternal: async (m) => {
    if (behave.emailErrors.length) throw behave.emailErrors.shift();
    sent.email.push({ ...m, via: "service" });
    return { success: true, id: `ses${sent.email.length}`, provider: "ses", from: "team@subone.com" };
  },
});

const engine = require("../src/automation/engine");
const netGuard = require("../src/automation/netGuard");
const runner = require("../src/automation/runner");
const triggers = require("../src/automation/triggers");
const callables = require("../src/automation/workflowCallables");

// ---- fixtures ----
function reset() {
  store.clear();
  sent.sms.length = 0; sent.email.length = 0; sent.meter.length = 0;
  Object.assign(behave, { smsError: null, smsErrors: [], smsDelay: 0, mailbox: true, emailErrors: [], rateLimited: false });
  emailService.reset();
  store.set("SubAccount/s1", { agency_id: "ag1", name: "Sub One", timezone: "America/New_York" });
  store.set("Users/owner", { email: "owner@x.com", status: "active", agency_id: "ag1", role: "agency_owner" });
  store.set("Users/rep", { email: "rep@x.com", display_name: "Rita Rep", status: "active", agency_id: "ag1", role: "staff", assigned_subaccounts: ["s1"] });
  store.set("Contact/c1", { sub_account_id: "s1", first_name: "Jane", last_name: "Roe", email: "jane@x.com", phone: "+15551230000", tags: [], status: "lead" });
  store.set("Snippet/t1", { sub_account_id: "s1", body: "Hi {{first_name}}!" });
  store.set("EmailTemplate/e1", { sub_account_id: "s1", subject: "Hello {{first_name}}", body: "Unsubscribe: {{unsubscribe_link}}" });
}
const wf = (over = {}) => ({
  id: "w1", sub_account_id: "s1", name: "WF", status: "active", owner_uid: "owner",
  triggers: [{ id: "t", type: "contact_created", config: {} }], steps: [], settings: { allow_reenrollment: true }, ...over,
});
const putWf = (w) => store.set(`Automation/${w.id}`, w);
const created = () => ({ subAccountId: "s1", contactId: "c1", collection: "Contact", type: "contact_created", payload: {} });
const getRun = (id) => store.get(`AutomationRun/${id}`);
const runs = () => [...store.entries()].filter(([k]) => k.startsWith("AutomationRun/")).map(([k, v]) => ({ id: k.split("/")[1], ...v }));
const locks = () => [...store.keys()].filter((k) => k.startsWith("AutomationLock/"));
const dueNow = (id) => store.set(`AutomationRun/${id}`, { ...getRun(id), resume_at: new Date(Date.now() - 1000).toISOString() });
const sms = (id = "s") => ({ id, kind: "action", type: "send_sms", config: { template_id: "t1" } });
const tag = (id, t) => ({ id, kind: "action", type: "add_tag", config: { tag: t } });

// ---- 1. transient send failures are retried ----

test("rate-limited SMS parks the run on the same step with backoff, then succeeds; attempts are logged", async () => {
  reset();
  putWf(wf({ steps: [sms("s"), tag("after", "done")] }));
  const limited = Object.assign(new Error("Too many requests"), { code: "resource-exhausted" });
  behave.smsErrors = [limited];
  const [r] = await runner.processEvents([created()], "rt1");
  assert.strictEqual(r.status, "waiting");
  const run = getRun("rt1_0_w1");
  assert.strictEqual(run.current_node_id, "s");
  assert.deepStrictEqual(run.retry, { node_id: "s", attempts: 1 });
  const wait = Date.parse(run.resume_at) - Date.now();
  assert.ok(wait > 50000 && wait <= 60000, "first retry after ~1 minute");
  assert.strictEqual(run.steps[0].status, "retrying");
  assert.strictEqual(run.steps[0].attempts, 1);
  assert.match(run.steps[0].message, /Trying again in 1 minute \(attempt 1 of 5\)/);

  dueNow("rt1_0_w1");
  await runner.resumeDueRuns();
  const done = getRun("rt1_0_w1");
  assert.strictEqual(done.status, "success", "the retrying entry does not make the run partial");
  assert.strictEqual(sent.sms.length, 1);
  assert.strictEqual(done.steps.find((s) => s.node_id === "s" && s.status === "success").attempts, 2);
  assert.deepStrictEqual(store.get("Contact/c1").tags, ["done"]);
  assert.strictEqual(done.retry, null);
});

test("a send that keeps failing transiently gives up after 5 attempts; a permanent error fails at once", async () => {
  reset();
  putWf(wf({ steps: [sms("s")] }));
  behave.smsError = Object.assign(new Error("Twilio: Service Unavailable"), { status: 503 });
  await runner.processEvents([created()], "rt2");
  const backoffs = [];
  for (let i = 0; i < 4; i++) {
    const run = getRun("rt2_0_w1");
    assert.strictEqual(run.status, "waiting");
    backoffs.push(Math.round((Date.parse(run.resume_at) - Date.now()) / 60000));
    dueNow("rt2_0_w1");
    await runner.resumeDueRuns();
  }
  assert.deepStrictEqual(backoffs, [1, 5, 15, 60]);
  const run = getRun("rt2_0_w1");
  assert.strictEqual(run.status, "failed");
  assert.match(run.steps.at(-1).message, /gave up after 5 attempts/);
  assert.strictEqual(run.steps.at(-1).attempts, 5);
  assert.strictEqual(store.get("Automation/w1").failed_count, 1);

  reset();
  putWf(wf({ steps: [sms("s")] }));
  behave.smsError = Object.assign(new Error("Invalid phone number format for (+1)."), { code: "invalid-argument" });
  const [r] = await runner.processEvents([created()], "rt3");
  assert.strictEqual(r.status, "failed");
});

test("retry classifier: rate limits, 429 / 5xx, network errors yes; validation errors and plain step failures no", () => {
  const yes = [{ code: "resource-exhausted" }, { code: "unavailable" }, { status: 429 }, { statusCode: 502 }, { response: { status: 503 } },
    { message: "Twilio request timed out." }, { message: "SendGrid: Too Many Requests" }, { message: "socket hang up" }, { code: 14 }, { isStepFailure: true, retryable: true }];
  const no = [{ code: "invalid-argument", message: "Invalid phone number" }, { status: 400 }, { isStepFailure: true, message: "Template not found" }, { message: "max 500 contacts" }];
  for (const e of yes) assert.ok(engine.isRetryableError(e), JSON.stringify(e));
  for (const e of no) assert.ok(!engine.isRetryableError(e), JSON.stringify(e));
});

// ---- 2. contact / appointment writes made by a workflow trigger OTHER workflows ----

test("contact writes are stamped with the workflow + hops: other workflows fire, the writer does not, chains stop", async () => {
  const before = { sub_account_id: "s1", tags: [] };
  const meta = (hops, id = "wA") => ({ automation_meta: { last_run_id: "r1", write_id: `x${hops}`, automation_id: id, hops, updated_at: `2026-11-0${hops}T00:00:00Z` } });
  const ev = engine.detectContactEvents("c1", before, { ...before, tags: ["vip"], ...meta(1) });
  assert.ok(ev.length && ev.every((e) => e.sourceAutomationId === "wA" && e.hops === 1));
  assert.deepStrictEqual(engine.detectContactEvents("c1", { ...before, ...meta(4) }, { ...before, tags: ["vip"], ...meta(5) }), [], "hop limit");
  // a legacy stamp (no workflow id) still triggers nothing
  assert.deepStrictEqual(engine.detectContactEvents("c1", before, { ...before, tags: ["vip"], automation_meta: { last_run_id: "r9", write_id: "w", updated_at: "x" } }), []);

  reset();
  putWf(wf({ id: "wA", triggers: [{ id: "t", type: "tag_added", config: { tag: "vip" } }], steps: [tag("a", "from-A")] }));
  putWf(wf({ id: "wB", triggers: [{ id: "t", type: "tag_added", config: { tag: "vip" } }], steps: [tag("b", "from-B")] }));
  const res = await runner.processEvents(ev.map((e) => ({ ...e, record: {} })), "cw1");
  assert.deepStrictEqual(res.map((r) => r.automationId), ["wB"], "the writer (wA) is skipped");
  const stamp = store.get("Contact/c1").automation_meta;
  assert.strictEqual(stamp.automation_id, "wB");
  assert.strictEqual(stamp.hops, 2, "hops of the triggering event + 1");
});

test("appointment status written by a workflow carries the stamp; detection skips the writer and stops at the hop limit", async () => {
  reset();
  store.set("Appointment/a1", { sub_account_id: "s1", contact_id: "c1", start_time: "2026-12-01T10:00:00Z", status: "scheduled" });
  putWf(wf({ steps: [{ id: "u", kind: "action", type: "update_appointment_status", config: { status: "confirmed" } }] }));
  await runner.processEvents([created()], "ap1");
  const after = store.get("Appointment/a1");
  assert.strictEqual(after.automation_meta.automation_id, "w1");
  const events = engine.detectAppointmentEvents("a1", { sub_account_id: "s1", contact_id: "c1", status: "scheduled" }, after);
  assert.strictEqual(events[0].sourceAutomationId, "w1");
  assert.strictEqual(events[0].hops, 1);
  const loop = { ...after, automation_meta: { ...after.automation_meta, write_id: "zz", hops: engine.MAX_AUTOMATION_HOPS, updated_at: "2999-01-01" } };
  assert.deepStrictEqual(engine.detectAppointmentEvents("a1", after, { ...loop, status: "completed" }), []);
});

test("test runs never trigger other workflows (hop-limit stamp) and never enroll for real via Add to workflow", async () => {
  reset();
  putWf(wf({ id: "w2", triggers: [{ id: "t", type: "tag_added", config: {} }], steps: [tag("x", "second")] }));
  const automation = wf({ steps: [tag("a", "tested"), { id: "aw", kind: "action", type: "add_to_workflow", config: { workflow_id: "w2" } }] });
  const steps = await runner.runTest(automation, { id: "c1", ...store.get("Contact/c1") }, { id: "s1", ...store.get("SubAccount/s1") }, "test_1");
  assert.match(steps[1].message, /Test run: would add/);
  assert.strictEqual(runs().length, 0, "nothing enrolled");
  assert.strictEqual(store.get("Contact/c1").automation_meta.hops, engine.MAX_AUTOMATION_HOPS);
  assert.strictEqual(store.get("Contact/c1").automation_meta.test, true);
});

// ---- 3 + 11. per-record uniqueness, locks, dedupe ----

test("appointment / opportunity triggers enroll once per record: a second appointment gets its own run", async () => {
  reset();
  const start = new Date(Date.now() + 5 * 86400000).toISOString();
  putWf(wf({ triggers: [{ id: "t", type: "appointment_created", config: {} }], steps: [{ id: "w", kind: "wait", config: { amount: 1, unit: "days" } }] }));
  const ev = (id) => ({ subAccountId: "s1", contactId: "c1", collection: "Appointment", recordId: id, type: "appointment_created", payload: {}, record: { id, start_time: start } });
  await runner.processEvents([ev("a1")], "pr1");
  await runner.processEvents([ev("a2")], "pr2");
  await runner.processEvents([ev("a1")], "pr3"); // same appointment again: blocked
  assert.deepStrictEqual(runs().map((r) => r.record_id).sort(), ["a1", "a2"]);
  assert.deepStrictEqual(locks().sort(), ["AutomationLock/w1_c1_a1", "AutomationLock/w1_c1_a2"]);
});

test("the enrollment lock stops two simultaneous events from enrolling a contact twice, and is released at the end", async () => {
  reset();
  putWf(wf({ steps: [{ id: "w", kind: "wait", config: { amount: 1, unit: "hours" } }, tag("a", "x")] }));
  await Promise.all([runner.processEvents([created()], "lk1"), runner.processEvents([created()], "lk2")]);
  assert.strictEqual(runs().length, 1);
  assert.deepStrictEqual(locks(), ["AutomationLock/w1_c1"]);
  const id = runs()[0].id;
  dueNow(id);
  await runner.resumeDueRuns();
  assert.strictEqual(getRun(id).status, "success");
  assert.deepStrictEqual(locks(), [], "released when the run ends");
  await runner.processEvents([created()], "lk3");
  assert.strictEqual(runs().length, 2, "re-entry works after the lock is released");

  // a lock left behind by a run that already ended (crash) is taken over
  reset();
  putWf(wf({ steps: [tag("a", "x")] }));
  store.set("AutomationLock/w1_c1", { run_id: "old", created_at: "2020-01-01T00:00:00Z" });
  store.set("AutomationRun/old", { status: "success", automation_id: "w1", contact_id: "c1", sub_account_id: "s1" });
  const [r] = await runner.processEvents([created()], "lk4");
  assert.strictEqual(r.status, "success");
});

test("one write with several matching events enrolls a workflow once", async () => {
  reset();
  putWf(wf({ triggers: [{ id: "t", type: "tag_added", config: {} }], steps: [tag("a", "hit")] }));
  const ev = (t) => ({ subAccountId: "s1", contactId: "c1", collection: "Contact", type: "tag_added", payload: { tag: t } });
  const res = await runner.processEvents([ev("one"), ev("two")], "dd1");
  assert.strictEqual(res.length, 1);
  assert.strictEqual(runs().length, 1);
});

// ---- 4. appointment-anchored waits ----

test("a wait anchored to an appointment follows a reschedule and ends on cancellation", async () => {
  reset();
  const day = 86400000;
  const start = new Date(Date.now() + 3 * day).toISOString();
  store.set("Appointment/ap1", { sub_account_id: "s1", contact_id: "c1", start_time: start, status: "scheduled" });
  putWf(wf({ triggers: [{ id: "t", type: "appointment_created", config: {} }], steps: [
    { id: "w", kind: "wait", config: { mode: "event_time", anchor: "appointment", direction: "before", amount: 1, unit: "days" } },
    tag("a", "reminded"),
  ] }));
  const ev = { subAccountId: "s1", contactId: "c1", collection: "Appointment", recordId: "ap1", type: "appointment_created", payload: {}, record: { id: "ap1", ...store.get("Appointment/ap1") } };
  await runner.processEvents([ev], "an1");
  let run = getRun("an1_0_w1");
  assert.strictEqual(run.wait_anchor_appointment_id, "ap1");
  assert.strictEqual(run.wait_anchor.direction, "before");

  // rescheduled 2 days later: the appointment watcher wakes the run, the worker re-parks it at the new time
  const before = store.get("Appointment/ap1");
  const later = new Date(Date.parse(start) + 2 * day).toISOString();
  store.set("Appointment/ap1", { ...before, start_time: later });
  assert.strictEqual(await runner.retargetAppointmentWaits("ap1", before, store.get("Appointment/ap1")), 1);
  await runner.resumeDueRuns();
  run = getRun("an1_0_w1");
  assert.strictEqual(run.status, "waiting");
  assert.strictEqual(run.resume_at, new Date(Date.parse(later) - day).toISOString());
  assert.match(run.steps.at(-1).message, /appointment moved/);
  assert.deepStrictEqual(store.get("Contact/c1").tags, []);

  // cancelled: the contact leaves the workflow, the reminder is never sent
  const b2 = store.get("Appointment/ap1");
  store.set("Appointment/ap1", { ...b2, status: "cancelled" });
  await runner.retargetAppointmentWaits("ap1", b2, store.get("Appointment/ap1"));
  await runner.resumeDueRuns();
  run = getRun("an1_0_w1");
  assert.strictEqual(run.status, "stopped");
  assert.match(run.steps.at(-1).message, /cancelled/);
  assert.deepStrictEqual(store.get("Contact/c1").tags, []);
  assert.strictEqual(store.get("Automation/w1").stopped_count, 1);
  assert.deepStrictEqual(locks(), []);

  // if_cancelled: "continue"
  reset();
  store.set("Appointment/ap1", { sub_account_id: "s1", contact_id: "c1", start_time: start, status: "scheduled" });
  putWf(wf({ triggers: [{ id: "t", type: "appointment_created", config: {} }], steps: [
    { id: "w", kind: "wait", config: { mode: "event_time", anchor: "appointment", direction: "before", amount: 1, unit: "days", if_cancelled: "continue" } },
    tag("a", "followed-up"),
  ] }));
  await runner.processEvents([{ ...ev, record: { id: "ap1", ...store.get("Appointment/ap1") } }], "an2");
  store.set("Appointment/ap1", { ...store.get("Appointment/ap1"), status: "cancelled" });
  dueNow("an2_0_w1");
  await runner.resumeDueRuns();
  assert.deepStrictEqual(store.get("Contact/c1").tags, ["followed-up"]);
});

// ---- 5 + 6. time budget, queued runs, manual enroll source ----

test("past its time budget a trigger queues the run instead of running it; the resume worker starts it", async () => {
  reset();
  putWf(wf({ steps: [tag("a", "late")] }));
  const [r] = await runner.processEvents([created()], "tb1", { deadline: Date.now() - 1 });
  assert.strictEqual(r.status, "queued");
  const run = getRun("tb1_0_w1");
  assert.strictEqual(run.status, "waiting");
  assert.strictEqual(run.queued, true);
  assert.strictEqual(run.current_node_id, "a");
  assert.deepStrictEqual(store.get("Contact/c1").tags, []);
  await runner.resumeDueRuns();
  assert.strictEqual(getRun("tb1_0_w1").status, "success");
  assert.deepStrictEqual(store.get("Contact/c1").tags, ["late"]);
});

test("a run that reaches the deadline mid-way is parked at its next step (resume_at now), not cut off", async () => {
  reset();
  putWf(wf({ steps: [sms("s"), tag("b", "two")] }));
  behave.smsDelay = 80; // the send takes longer than the time left
  const [r] = await runner.processEvents([created()], "dl1", { deadline: Date.now() + 40 });
  assert.strictEqual(r.status, "waiting");
  const run = getRun("dl1_0_w1");
  assert.strictEqual(run.current_node_id, "b");
  assert.ok(Date.parse(run.resume_at) <= Date.now());
  assert.strictEqual(sent.sms.length, 1);
  assert.deepStrictEqual(store.get("Contact/c1").tags, []);
  behave.smsDelay = 0;
  await runner.resumeDueRuns();
  assert.strictEqual(getRun("dl1_0_w1").status, "success");
  assert.strictEqual(sent.sms.length, 1, "the SMS is not sent again");
  assert.deepStrictEqual(store.get("Contact/c1").tags, ["two"]);
});

test("manual enroll can queue runs and records where they came from", async () => {
  reset();
  putWf(wf({ steps: [tag("a", "added")] }));
  const status = await runner.manualEnroll({ id: "w1", ...store.get("Automation/w1") }, { id: "c1", ...store.get("Contact/c1") }, { id: "s1" }, { batchId: "b1", by: "rep", source: "pipeline", queue: true, stats: false });
  assert.strictEqual(status, "queued");
  const run = getRun("b1_c1_w1");
  assert.strictEqual(run.source, "pipeline");
  assert.strictEqual(run.trigger_payload.source, "pipeline");
  assert.strictEqual(store.get("Automation/w1").enrolled_total, undefined, "stats left to the caller (one bump per batch)");
});

// ---- 7. resume worker ----

test("the resume worker drains several batches, a few at a time, and never runs a claimed run twice", async () => {
  reset();
  putWf(wf({ steps: [{ id: "w", kind: "wait", config: { amount: 1, unit: "hours" } }, tag("a", "x")] }));
  for (let i = 0; i < 7; i++) {
    store.set(`Contact/k${i}`, { sub_account_id: "s1", first_name: `K${i}`, tags: [] });
    await runner.processEvents([{ ...created(), contactId: `k${i}` }], `rw${i}`);
    dueNow(`rw${i}_0_w1`);
  }
  const [a, b] = await Promise.all([runner.resumeDueRuns({ batchSize: 3, concurrency: 2 }), runner.resumeDueRuns({ batchSize: 3, concurrency: 2 })]);
  assert.strictEqual(a.resumed + b.resumed, 7);
  assert.ok(runs().every((r) => r.status === "success"));
  assert.strictEqual(store.get("Automation/w1").run_count, 7);
});

// ---- 8. SSRF guard ----

test("private / reserved addresses are refused in every IPv4 / IPv6 spelling", () => {
  for (const ip of ["::ffff:a9fe:a9fe", "::ffff:169.254.169.254", "0:0:0:0:0:ffff:7f00:1", "169.254.169.254", "10.1.2.3", "100.64.0.1", "198.18.0.1",
    "224.0.0.1", "255.255.255.255", "0.0.0.0", "::1", "::", "fe80::1%eth0", "fd00::1", "64:ff9b::a9fe:a9fe", "2002:a9fe:a9fe::1", "::127.0.0.1", "2001:db8::1", "not-an-ip"]) {
    assert.ok(netGuard.isPrivateAddress(ip), ip);
  }
  for (const ip of ["8.8.8.8", "2606:4700:4700::1111", "64:ff9b::808:808", "2002:808:808::1"]) assert.ok(!netGuard.isPrivateAddress(ip), ip);
  assert.ok(runner.isPrivateAddress("::ffff:a9fe:a9fe"));
});

test("assertPublicUrl refuses internal names, decimal / hex IPs and names that resolve to a private address", async () => {
  const lookup = async (host) => (host === "evil.example" ? [{ address: "8.8.8.8", family: 4 }, { address: "::ffff:a9fe:a9fe", family: 6 }] : [{ address: "93.184.216.34", family: 4 }]);
  for (const url of ["http://localhost/x", "http://metadata.google.internal/", "http://2130706433/", "http://0x7f.1/", "http://[::ffff:a9fe:a9fe]/", "http://evil.example/"]) {
    await assert.rejects(netGuard.assertPublicUrl(url, { lookup }), /private or internal/, url);
  }
  await assert.rejects(netGuard.assertPublicUrl("ftp://x.example", { lookup }), /http/);
  const ok = await netGuard.assertPublicUrl("https://hooks.example/a?b=1", { lookup });
  assert.deepStrictEqual([ok.address, ok.family, ok.url.host], ["93.184.216.34", 4, "hooks.example"]);
});

test("webhook requests connect to the checked IP only, drop dangerous headers, cap the response, time out", async () => {
  const seen = [];
  const server = http.createServer((req, res) => {
    seen.push({ host: req.headers.host, headers: req.headers, url: req.url });
    if (req.url === "/big") { res.writeHead(200); res.end(Buffer.alloc(10000, 97)); return; }
    if (req.url === "/slow") return; // never answers
    res.writeHead(201); res.end("ok");
  });
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  const port = server.address().port;
  try {
    // "pinned.example" does not resolve anywhere: the request still reaches the pinned address (no second DNS lookup).
    const headers = await netGuard.cleanHeaders([{ key: "Host", value: "evil" }, { key: "Metadata-Flavor", value: "Google" }, { key: "X-Google-Thing", value: "1" }, { key: "X-Api-Key", value: "abc\r\nInjected: 1" }]);
    assert.deepStrictEqual(Object.keys(headers), ["X-Api-Key"]);
    assert.strictEqual(headers["X-Api-Key"], "abc Injected: 1");
    const res = await netGuard.safeRequest({ url: new URL(`http://pinned.example:${port}/hook`), address: "127.0.0.1", family: 4, method: "POST", headers, body: "{}" });
    assert.strictEqual(res.status, 201);
    assert.strictEqual(seen[0].host, `pinned.example:${port}`);
    assert.strictEqual(seen[0].headers["x-api-key"], "abc Injected: 1");
    assert.ok(!("metadata-flavor" in seen[0].headers));

    const big = await netGuard.safeRequest({ url: new URL(`http://pinned.example:${port}/big`), address: "127.0.0.1", family: 4, method: "GET", maxBytes: 1000 });
    assert.strictEqual(big.truncated, true);
    await assert.rejects(netGuard.safeRequest({ url: new URL(`http://pinned.example:${port}/slow`), address: "127.0.0.1", family: 4, method: "GET", timeoutMs: 200 }), (e) => /timed out/.test(e.message) && e.retryable === true);
  } finally {
    server.closeAllConnections?.();
    await new Promise((r) => server.close(r));
  }
});

test("webhook step: 5xx is retried, other non-2xx fail, each webhook step is metered once per execution", async () => {
  const server = http.createServer((req, res) => { res.writeHead(req.url === "/down" ? 503 : req.url === "/bad" ? 404 : 200); res.end(); });
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  const port = server.address().port;
  const real = netGuard.assertPublicUrl;
  netGuard.assertPublicUrl = async (raw) => ({ url: new URL(raw), address: "127.0.0.1", family: 4 });
  try {
    reset();
    putWf(wf({ steps: [
      { id: "h1", kind: "action", type: "custom_webhook", config: { url: `http://hooks.example:${port}/ok` } },
      { id: "h2", kind: "action", type: "custom_webhook", config: { url: `http://hooks.example:${port}/bad` } },
      { id: "h3", kind: "action", type: "custom_webhook", config: { url: `http://hooks.example:${port}/down` } },
    ] }));
    await runner.processEvents([created()], "wh1");
    const run = getRun("wh1_0_w1");
    assert.deepStrictEqual(run.steps.map((s) => s.status), ["success", "failed", "retrying"]);
    assert.strictEqual(run.current_node_id, "h3");
    assert.deepStrictEqual(sent.meter, ["wf:wh1_0_w1:h1:0", "wf:wh1_0_w1:h2:0", "wf:wh1_0_w1:h3:0"], "one meter key per webhook step");
  } finally {
    netGuard.assertPublicUrl = real;
    server.closeAllConnections?.();
    await new Promise((r) => server.close(r));
  }
});

// ---- 9. owner mailbox fallback + owner transfer ----

test("when the owner left, workflow emails and notifications go out from the sub-account's sender", async () => {
  reset();
  store.set("Users/owner", { ...store.get("Users/owner"), status: "inactive" });
  putWf(wf({ steps: [
    { id: "e", kind: "action", type: "send_email", config: { template_id: "e1" } },
    { id: "n", kind: "action", type: "internal_notification", config: { recipients: ["rep@x.com"], subject: "New lead {{first_name}}", body: "Call" } },
  ] }));
  const [r] = await runner.processEvents([created()], "ow1");
  assert.strictEqual(r.status, "success");
  assert.deepStrictEqual(sent.email.map((m) => m.via), ["service", "service"]);
  assert.strictEqual(sent.email[0].senderName, "Sub One Team");
  assert.strictEqual(sent.email[1].category, "notification");
  // no sender at all: a message that says what to do (transfer the workflow / set up email)
  reset();
  store.set("Users/owner", { ...store.get("Users/owner"), status: "inactive" });
  emailService.set({ ready: false, problem: "The platform's email service is not set up yet." });
  putWf(wf({ steps: [{ id: "e", kind: "action", type: "send_email", config: { template_id: "e1" } }] }));
  await runner.processEvents([created()], "ow2");
  assert.match(getRun("ow2_0_w1").steps[0].message, /no longer an active member.*The platform's email service is not set up yet\. Transfer the workflow/);
  assert.doesNotMatch(getRun("ow2_0_w1").steps[0].message, /SendGrid/);
  assert.doesNotMatch(getRun("ow2_0_w1").steps[0].message, /Re-save/);
});

test("workflow email: too fast for the email service is tried again later; an email that went out after all is never sent twice", async () => {
  reset();
  behave.mailbox = false;
  behave.emailErrors = [new Error("AWS SES: Maximum sending rate exceeded.")];
  putWf(wf({ steps: [{ id: "e", kind: "action", type: "send_email", config: { template_id: "e1" } }] }));
  const [first] = await runner.processEvents([created()], "thr1");
  assert.strictEqual(first.status, "waiting");
  assert.strictEqual(sent.email.length, 0);
  store.set("AutomationRun/thr1_0_w1", { ...getRun("thr1_0_w1"), resume_at: new Date(Date.now() - 1000).toISOString() });
  await runner.resumeDueRuns();
  assert.strictEqual(getRun("thr1_0_w1").status, "success");
  assert.strictEqual(sent.email.length, 1);

  // the answer of the first attempt got lost, but SES reported the email as accepted before the retry
  reset();
  behave.mailbox = false;
  behave.emailErrors = [new Error("AWS SES: socket hang up")];
  putWf(wf({ steps: [{ id: "e", kind: "action", type: "send_email", config: { template_id: "e1" } }] }));
  assert.strictEqual((await runner.processEvents([created()], "thr2"))[0].status, "waiting");
  const [key, row] = [...store.entries()].find(([k]) => k.startsWith("CampaignRecipient/"));
  assert.deepStrictEqual([row.status, row.interrupted], ["failed", true]);
  store.set(key, { ...row, status: "sent", interrupted: false, accepted_at: new Date().toISOString() }); // growth/emailEvents.js on the Send event
  store.set("AutomationRun/thr2_0_w1", { ...getRun("thr2_0_w1"), resume_at: new Date(Date.now() - 1000).toISOString() });
  await runner.resumeDueRuns();
  assert.strictEqual(getRun("thr2_0_w1").status, "success");
  assert.match(getRun("thr2_0_w1").steps.at(-1).message, /already sent by the previous attempt/);
  assert.strictEqual(sent.email.length, 0);
});

test("transferWorkflowOwner: sub-account admins only, the new owner must be an active team member", async () => {
  reset();
  putWf(wf());
  const admin = { uid: "owner", profile: store.get("Users/owner") };
  store.set("Users/owner", { ...store.get("Users/owner") });
  const staff = { uid: "rep", profile: store.get("Users/rep") };
  await assert.rejects(callables.transferOwner(staff, { accountId: "s1", automationId: "w1", newOwnerUid: "rep" }), /Only a sub-account admin/);
  store.set("Users/outsider", { email: "o@y.com", status: "active", agency_id: "ag9", role: "staff", assigned_subaccounts: ["s9"] });
  await assert.rejects(callables.transferOwner(admin, { accountId: "s1", automationId: "w1", newOwnerUid: "outsider" }), /active member/);
  const out = await callables.transferOwner(admin, { accountId: "s1", automationId: "w1", newOwnerUid: "rep" });
  assert.strictEqual(out.owner_name, "Rita Rep");
  assert.strictEqual(store.get("Automation/w1").owner_uid, "rep");
  assert.strictEqual(store.get("Automation/w1").updated_by, "owner");
});

test("transferWorkflowOwner: the owner of ANOTHER agency who joined as staff is not an admin here", async () => {
  reset();
  putWf(wf());
  store.set("Users/otherOwner", { email: "b@y.com", status: "active", agency_id: "ag9", role: "agency_owner", assigned_subaccounts: ["s1"], subaccount_access: { s1: { role: "staff" } } });
  const otherOwner = { uid: "otherOwner", profile: store.get("Users/otherOwner") };
  await assert.rejects(callables.transferOwner(otherOwner, { accountId: "s1", automationId: "w1", newOwnerUid: "rep" }), /Only a sub-account admin/);
  assert.notStrictEqual(store.get("Automation/w1").owner_uid, "rep");
  // Made an admin of the sub-account, they may.
  otherOwner.profile = { ...otherOwner.profile, subaccount_access: { s1: { role: "sub_account_admin" } } };
  assert.strictEqual((await callables.transferOwner(otherOwner, { accountId: "s1", automationId: "w1", newOwnerUid: "rep" })).owner_uid, "rep");
});

// ---- 10. stop / wake races ----

test("stopping is transactional: a run that already moved on is not stopped, and a stop counts once", async () => {
  reset();
  putWf(wf({ steps: [{ id: "w", kind: "wait", config: { amount: 1, unit: "days" } }, tag("a", "x")] }));
  await runner.processEvents([created()], "st1");
  const ref = fakeDb.collection("AutomationRun").doc("st1_0_w1");
  const data = getRun("st1_0_w1");
  const results = await Promise.all([runner.stopRun(ref, data, "one"), runner.stopRun(ref, data, "two")]);
  assert.deepStrictEqual(results.filter(Boolean).length, 1);
  assert.strictEqual(store.get("Automation/w1").enrolled_active, 0);
  assert.strictEqual(store.get("Automation/w1").stopped_count, 1);
  assert.strictEqual(await runner.stopRun(ref, data, "late"), false);
});

// ---- 17. STOP never counts as a reply ----

test("an opt-out (STOP) neither wakes a Wait-for-reply nor triggers Stop on response; a normal reply does", async () => {
  reset();
  putWf(wf({ id: "wr", steps: [{ id: "w", kind: "wait", config: { mode: "reply", amount: 1, unit: "days" } }, tag("a", "replied")] }));
  putWf(wf({ id: "so", settings: { stop_on_response: true, allow_reenrollment: true }, steps: [sms("s"), { id: "w", kind: "wait", config: { amount: 1, unit: "days" } }] }));
  await runner.processEvents([created()], "op");
  const act = { sub_account_id: "s1", contact_id: "c1", type: "sms", direction: "inbound", opt_keyword: "stop" };
  const [stopEvent] = engine.detectActivityEvents("m1", null, act);
  assert.deepStrictEqual(stopEvent.payload, { channel: "sms", body: "", intent: "stop", opt_out: true });
  await runner.processEvents([{ ...stopEvent, record: act }], "op-stop");
  assert.strictEqual(getRun("op_0_wr").wait_for_reply, true);
  assert.strictEqual(getRun("op_0_so").status, "waiting");

  const reply = engine.detectActivityEvents("m2", null, { ...act, opt_keyword: undefined })[0];
  await runner.processEvents([{ ...reply, record: {} }], "op-reply");
  assert.strictEqual(getRun("op_0_wr").last_wait_result, "replied");
  assert.strictEqual(getRun("op_0_so").status, "stopped");
});

// ---- 18. dry run ----

test("dry run walks the workflow for a contact without sending or writing anything", async () => {
  reset();
  const automation = wf({ steps: [
    tag("a", "vip"),
    { id: "ie", kind: "if_else", branches: [{ id: "b", name: "VIP", match: "all", conditions: [{ field: "contact.tags", operator: "has_tag", value: "vip" }], steps: [sms("s")] }], else_steps: [] },
    { id: "w", kind: "wait", config: { amount: 2, unit: "days" } },
    { id: "e", kind: "action", type: "send_email", config: { template_id: "e1" } },
    { id: "h", kind: "action", type: "custom_webhook", config: { url: "https://hooks.example/x" } },
  ] });
  putWf(automation);
  const snapshot = JSON.stringify([...store.entries()]);
  const plan = await runner.previewWorkflow(automation, { id: "c1", ...store.get("Contact/c1") }, { id: "s1", ...store.get("SubAccount/s1") });
  assert.strictEqual(JSON.stringify([...store.entries()]), snapshot, "nothing written");
  assert.strictEqual(sent.sms.length + sent.email.length + sent.meter.length, 0, "nothing sent");
  assert.deepStrictEqual(plan.map((p) => [p.stepId, p.outcome]), [["a", "would_run"], ["ie", "branch"], ["s", "would_run"], ["w", "wait"], ["e", "would_run"], ["h", "would_run"]]);
  assert.match(plan[1].detail, /VIP/, "the If/Else sees the tag the earlier step would add");
  assert.strictEqual(plan[2].preview.message, "Hi Jane!");
  assert.strictEqual(plan[4].preview.subject, "Hello Jane");
  assert.ok(Date.parse(plan[3].until) > Date.now() + 86400000);

  store.set("Contact/c1", { ...store.get("Contact/c1"), dnd_settings: { sms: true } });
  const plan2 = await runner.previewWorkflow(automation, { id: "c1", ...store.get("Contact/c1") }, { id: "s1" });
  assert.strictEqual(plan2.find((p) => p.stepId === "s").outcome, "would_fail");
});

// ---- 19. manual retry ----

test("retryWorkflowRun re-runs only the failed step, then the enrollment counts as a success", async () => {
  reset();
  putWf(wf({ steps: [{ id: "e", kind: "action", type: "send_email", config: { template_id: "missing" } }, tag("a", "after")] }));
  const [r] = await runner.processEvents([created()], "rr1");
  assert.strictEqual(r.status, "partial");
  assert.strictEqual(store.get("Automation/w1").failed_count, 1);
  await assert.rejects(callables.retryRun({ runId: "rr1_0_w1", accountId: "s2" }), /does not belong/);

  store.set("EmailTemplate/missing", { sub_account_id: "s1", subject: "Fixed", body: "Now it exists" });
  const out = await callables.retryRun({ runId: "rr1_0_w1", accountId: "s1", by: "Rita" });
  assert.deepStrictEqual([out.restartAt, out.mode], ["e", "step"]);
  const parked = getRun("rr1_0_w1");
  assert.strictEqual(parked.status, "waiting");
  assert.strictEqual(parked.retry_mode, "single");
  assert.strictEqual(store.get("Automation/w1").enrolled_active, 1);
  assert.strictEqual(store.get("Automation/w1").failed_count, 0);

  await runner.resumeDueRuns();
  const done = getRun("rr1_0_w1");
  assert.strictEqual(done.status, "success");
  assert.strictEqual(sent.email.length, 1);
  assert.strictEqual(store.get("Contact/c1").tags.filter((t) => t === "after").length, 1, "the steps after it did not run twice");
  assert.strictEqual(store.get("Automation/w1").run_count, 1);
  assert.strictEqual(store.get("Automation/w1").completed_count, 1);
  await assert.rejects(callables.retryRun({ runId: "rr1_0_w1", accountId: "s1" }), /Only enrollments with a failed step/);
});

// ---- 20 + 21. stats, TTL, log trimming, unpublish ----

test("finished runs get a TTL date and counters; long logs keep the latest 200 entries", async () => {
  reset();
  putWf(wf({ steps: [tag("a", "x")] }));
  await runner.processEvents([created()], "tt1");
  const run = getRun("tt1_0_w1");
  const days = (Date.parse(run.expires_at) - Date.parse(run.finished_at)) / 86400000;
  assert.ok(days > 179 && days < 181);
  assert.strictEqual(store.get("Automation/w1").completed_count, 1);
  const many = Array.from({ length: 250 }, (_, i) => ({ index: i, status: "success" }));
  assert.strictEqual(runner.trimSteps(many).length, 200);
  const steps = runner.trimSteps(many);
  runner.logStep(steps, { status: "info", message: "next" });
  assert.strictEqual(steps.at(-1).index, 250, "numbering continues after trimming");
});

test("unpublishing a workflow stops (not fails) its waiting contacts, counted and unlocked", async () => {
  reset();
  putWf(wf({ steps: [{ id: "w", kind: "wait", config: { amount: 1, unit: "hours" } }, tag("a", "x")] }));
  await runner.processEvents([created()], "up1");
  store.set("Automation/w1", { ...store.get("Automation/w1"), status: "draft" });
  dueNow("up1_0_w1");
  await runner.resumeDueRuns();
  assert.strictEqual(getRun("up1_0_w1").status, "stopped");
  assert.match(getRun("up1_0_w1").steps.at(-1).message, /no longer published/);
  assert.strictEqual(store.get("Automation/w1").stopped_count, 1);
  assert.deepStrictEqual(locks(), []);
});

// ---- 14. workflow emails are tracked like campaigns ----

test("workflow emails get a recipient row, open pixel, unsubscribe link + header; opens fire Email opened triggers", async () => {
  reset();
  putWf(wf({ steps: [{ id: "e", kind: "action", type: "send_email", config: { template_id: "e1" } }] }));
  await runner.processEvents([created()], "em1");
  const mail = sent.email[0];
  assert.doesNotMatch(mail.text + mail.html, /\{\{\s*unsubscribe_link\s*\}\}/, "never sent literally");
  assert.match(mail.html, /trackOpen\/.+\.gif/);
  assert.match(mail.headers["List-Unsubscribe"], /^<https:\/\/.+\/unsubscribe\/[0-9a-f]+>$/);
  const [rid, rec] = [...store.entries()].find(([k]) => k.startsWith("CampaignRecipient/"));
  assert.strictEqual(rec.parent_collection, "Automation");
  assert.strictEqual(rec.automation_id, "w1");
  assert.strictEqual(rec.status, "sent");
  assert.strictEqual(store.get([...store.keys()].find((k) => k.startsWith("Activity/"))).campaign_recipient_id, rid.split("/")[1]);

  const [ev] = engine.detectCampaignRecipientEvents("r1", { ...rec, opened: false }, { ...rec, opened: true });
  assert.deepStrictEqual(ev.payload, { campaign_id: "", channel: "email", source: "workflow", workflow_id: "w1" });
  assert.ok(engine.triggerMatches({ type: "email_opened", config: { workflow_id: "w1" } }, ev));
  assert.ok(!engine.triggerMatches({ type: "email_opened", config: { workflow_id: "w9" } }, ev));
  assert.ok(!engine.triggerMatches({ type: "email_opened", config: { source: "campaign" } }, ev));
  // the sending workflow is not re-triggered by its own email; another one is
  putWf(wf({ id: "w2", triggers: [{ id: "t", type: "email_opened", config: {} }], steps: [tag("o", "opened")] }));
  putWf(wf({ id: "w1", triggers: [{ id: "t", type: "email_opened", config: {} }], steps: [tag("p", "self")] }));
  const res = await runner.processEvents([{ ...ev, record: { id: "r1", ...rec } }], "em2");
  assert.deepStrictEqual(res.map((r) => r.automationId), ["w2"]);
});

// ---- 12. birthdays in the sub-account's time zone ----

test("birthday runs are queued for 9:00 local time of the sub-account, once per year", async () => {
  // New York: 2026-11-17 09:00 EST = 14:00 UTC; the sweep runs at 04:00 UTC
  const now = Date.UTC(2026, 10, 17, 4, 0);
  const slots = engine.localTimesInRange("America/New_York", now - 7200000, now + 86400000, 9);
  assert.deepStrictEqual(slots.map((s) => [s.date, new Date(s.at).toISOString()]), [["2026-11-17", "2026-11-17T14:00:00.000Z"]]);
  const tokyo = engine.localTimesInRange("Asia/Tokyo", now - 7200000, now + 86400000, 9); // 09:00 JST = 00:00 UTC
  assert.deepStrictEqual(tokyo.map((s) => s.date), ["2026-11-18"]);
  assert.ok(engine.isBirthdayOn("2000-02-29", { year: 2027, month: 2, day: 28 }));

  reset();
  putWf(wf({ triggers: [{ id: "t", type: "birthday_reminder", config: {} }], trigger_types: ["birthday_reminder"], steps: [tag("a", "bday")] }));
  store.set("Contact/c1", { ...store.get("Contact/c1"), date_of_birth: "1990-11-17" });
  for (let i = 0; i < 3; i++) store.set(`Contact/z${i}`, { sub_account_id: "s1", first_name: "Z", date_of_birth: "1990-01-01", tags: [] });
  const out = await triggers.runBirthdayReminders({ now });
  assert.strictEqual(out.queued, 1);
  const run = getRun("birthday_2026_c1_0_w1");
  assert.strictEqual(run.status, "waiting");
  assert.strictEqual(run.resume_at, "2026-11-17T14:00:00.000Z");
  assert.strictEqual((await triggers.runBirthdayReminders({ now })).queued, 0, "a second sweep the same day queues nothing new");
});

// ---- 13, 15, 16, 23: small engine fixes ----

test("imports with skip_automation fire nothing on create; initial tags fire tag_added; more watched fields", () => {
  assert.deepStrictEqual(engine.detectContactEvents("c1", null, { sub_account_id: "s1", tags: ["a"], skip_automation: true }), []);
  const ev = engine.detectContactEvents("c1", null, { sub_account_id: "s1", tags: ["a", "b"] });
  assert.deepStrictEqual(ev.map((e) => [e.type, e.payload.tag || null]), [["contact_created", null], ["tag_added", "a"], ["tag_added", "b"]]);
  const changed = engine.detectContactEvents("c1", { sub_account_id: "s1", assigned_to: "u1", city: "Pune" }, { sub_account_id: "s1", assigned_to: "u2", city: "Delhi", date_of_birth: "1990-01-01" });
  assert.deepStrictEqual(changed.find((e) => e.type === "contact_updated").payload.fields.sort(), ["assigned_to", "city", "date_of_birth"]);
});

test("numeric conditions with an empty value are false (never 0)", () => {
  const ctx = (v) => ({ contact: { custom_fields: { score: v } } });
  const c = (op, value) => ({ field: "contact.custom_fields.score", operator: op, value });
  assert.strictEqual(engine.evaluateCondition(c("less_than", "5"), ctx("")), false);
  assert.strictEqual(engine.evaluateCondition(c("less_than", "5"), ctx(undefined)), false);
  assert.strictEqual(engine.evaluateCondition(c("greater_than", ""), ctx("3")), false);
  assert.strictEqual(engine.evaluateCondition(c("less_than", "5"), ctx("3")), true);
  assert.strictEqual(engine.evaluateCondition(c("greater_than", "-1"), ctx("0")), true);
});

test("contact.assigned_to conditions match the member's uid, email or name", () => {
  const ctx = { contact: { assigned_to: "rita@x.com" }, assignedAliases: ["rita@x.com", "rep", "Rita Rep"] };
  assert.ok(engine.evaluateCondition({ field: "contact.assigned_to", operator: "equals", value: "rep" }, ctx));
  assert.ok(!engine.evaluateCondition({ field: "contact.assigned_to", operator: "not_equals", value: "rep" }, ctx));
  assert.ok(engine.evaluateCondition({ field: "contact.assigned_to", operator: "is_empty" }, { contact: {} }));
});

test("time windows: overnight windows (22:00-06:00) open on their listed day and close next morning; next opening is exact", () => {
  const tw = { enabled: true, days: [5], start: "22:00", end: "06:00", timezone: "UTC" }; // Friday night
  assert.ok(engine.inTimeWindow(tw, Date.UTC(2026, 9, 23, 23, 0))); // Fri 23:00
  assert.ok(engine.inTimeWindow(tw, Date.UTC(2026, 9, 24, 5, 59))); // Sat 05:59
  assert.ok(!engine.inTimeWindow(tw, Date.UTC(2026, 9, 24, 6, 0))); // Sat 06:00
  assert.ok(!engine.inTimeWindow(tw, Date.UTC(2026, 9, 23, 5, 0))); // Fri 05:00 (Thursday is not listed)
  assert.strictEqual(engine.nextWindowOpen(tw, Date.UTC(2026, 9, 24, 7, 0)), "2026-10-30T22:00:00.000Z");
  const t0 = Date.now();
  for (let i = 0; i < 200; i++) engine.nextWindowOpen({ enabled: true, days: [1], start: "09:00", end: "17:00", timezone: "Asia/Kolkata" }, t0 + i * 3600000);
  assert.ok(Date.now() - t0 < 2000, "fast (cached formatter, day jumps)");
  const dst = { enabled: true, days: [0, 1, 2, 3, 4, 5, 6], start: "09:00", end: "17:00", timezone: "America/New_York" };
  assert.strictEqual(engine.nextWindowOpen(dst, Date.UTC(2026, 10, 1, 3, 0)), "2026-11-01T14:00:00.000Z"); // DST ends that morning
});

test("formatter dates use the account's time zone", () => {
  const lateNight = Date.UTC(2026, 10, 18, 3, 30); // 22:30 on Nov 17 in New York
  assert.deepStrictEqual(engine.applyFormatter("date_add_days", "now", "1", { timeZone: "America/New_York", now: lateNight }), { ok: true, value: "2026-11-18" });
  assert.deepStrictEqual(engine.applyFormatter("date_add_days", "now", "1", { now: lateNight }), { ok: true, value: "2026-11-19" });
  assert.deepStrictEqual(engine.applyFormatter("date_add_days", "2026-12-30", "5", { timeZone: "Asia/Tokyo" }), { ok: true, value: "2027-01-04" });
});

test("a workflow with broken steps says so (not 'no steps') when someone is enrolled", async () => {
  reset();
  putWf(wf({ steps: [{ id: "d", kind: "action", type: "add_tag" }, { id: "d", kind: "action", type: "add_tag" }] }));
  const [r] = await runner.processEvents([created()], "ce1");
  assert.strictEqual(r.status, "failed");
  assert.match(getRun("ce1_0_w1").steps[0].message, /can't run: Duplicate workflow step id/);
});

test("Add to workflow passes the hop count on, so workflows adding each other in a circle stop", async () => {
  reset();
  putWf(wf({ id: "w1", steps: [{ id: "a", kind: "action", type: "add_to_workflow", config: { workflow_id: "w2" } }] }));
  putWf(wf({ id: "w2", triggers: [{ id: "t", type: "tag_added", config: {} }], steps: [{ id: "b", kind: "action", type: "add_to_workflow", config: { workflow_id: "w1" } }] }));
  await runner.processEvents([created()], "cy1");
  assert.strictEqual(runs().length, 2, "w2 cannot add the contact back to w1 while it is still in w1");
  assert.strictEqual(runs().find((r) => r.automation_id === "w2").hops, 1);
  // an event that is already deep in a chain: the next hop is refused
  reset();
  putWf(wf({ id: "w1", steps: [{ id: "a", kind: "action", type: "add_to_workflow", config: { workflow_id: "w2" } }] }));
  putWf(wf({ id: "w2", triggers: [{ id: "t", type: "tag_added", config: {} }], steps: [tag("b", "x")] }));
  await runner.processEvents([{ ...created(), hops: engine.MAX_AUTOMATION_HOPS - 1 }], "cy2");
  assert.match(getRun("cy2_0_w1").steps[0].message, /loop guard/);
  assert.strictEqual(runs().length, 1);
});

// ---- 22. inbound webhook secrets ----

test("webhook secrets move to AutomationSecret: old URL keeps working until rotated, then only the new one", async () => {
  reset();
  putWf(wf({ triggers: [{ id: "t", type: "inbound_webhook", config: { webhook_secret: "legacy123" } }] }));
  const automation = () => ({ id: "w1", ...store.get("Automation/w1") });
  assert.ok(await triggers.webhookSecretMatches(automation(), "legacy123"), "before migration: the trigger config secret");
  const first = await callables.webhookUrlFor(automation());
  assert.match(first.url, /automationWebhook\/w1\/legacy123$/);
  assert.strictEqual(store.get("Automation/w1").triggers[0].config.webhook_secret, undefined, "removed from the doc viewers can read");
  assert.ok(await triggers.webhookSecretMatches(automation(), "legacy123"));
  const rotated = await callables.webhookUrlFor(automation(), { rotate: true });
  const secret = rotated.url.split("/").pop();
  assert.notStrictEqual(secret, "legacy123");
  assert.ok(!(await triggers.webhookSecretMatches(automation(), "legacy123")));
  assert.ok(await triggers.webhookSecretMatches(automation(), secret));
  // a stale copy of the trigger config written back by an old browser tab does not revive the old URL
  store.set("Automation/w1", { ...store.get("Automation/w1"), triggers: [{ id: "t", type: "inbound_webhook", config: { webhook_secret: "legacy123" } }] });
  assert.ok(!(await triggers.webhookSecretMatches(automation(), "legacy123")));
});

test("inbound webhook stores phone numbers in international format and finds the contact however it was typed", async () => {
  reset();
  store.set("Contact/c1", { ...store.get("Contact/c1"), email: "", phone: "+15551230000" });
  putWf(wf({ triggers: [{ id: "t", type: "inbound_webhook", config: {} }], steps: [tag("a", "hooked")] }));
  await callables.webhookUrlFor({ id: "w1", ...store.get("Automation/w1") });
  const secret = store.get("AutomationSecret/w1").secret;
  const call = async (body) => {
    const out = {};
    const res = { status(c) { out.code = c; return this; }, json(b) { out.body = b; return this; } };
    await triggers.handlers.automationWebhook({ method: "POST", path: `/w1/${secret}`, body }, res);
    return out;
  };
  const a = await call({ phone: "(555) 123-0000", first_name: "Jane" });
  assert.strictEqual(a.code, 200);
  assert.strictEqual(a.body.contact_id, "c1", "matched the existing contact");
  const b = await call({ phone: "555 777 8888", first_name: "New" });
  assert.strictEqual(b.body.created, true);
  assert.strictEqual(store.get(`Contact/${b.body.contact_id}`).phone, "+15557778888");
});
