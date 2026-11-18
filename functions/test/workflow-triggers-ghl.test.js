/**
 * GoHighLevel-parity workflow triggers, conditions and goals: new trigger events + filters (engine), nested AND / OR
 * condition groups, date / number / workflow operators, goalMatches, and the sweeps that fire time-based triggers
 * (birthday offset, custom date reminder, scheduler, task due reminder, legacy Task completion, reviews, overdue
 * invoices), the inbound-webhook field mapping and the module emitters (subscriptions, memberships).
 * Run with: cd functions && node --test test/workflow-triggers-ghl.test.js
 */
const test = require("node:test");
const assert = require("node:assert");
const path = require("node:path");

// ---- in-memory Firestore (where / in / ranges / array-contains / orderBy __name__ / startAfter / select / tx) ----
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
    async set(data, opts) { store.set(key, opts?.merge && store.has(key) ? { ...store.get(key), ...clone(data) } : clone(data)); },
    async create(data) { if (store.has(key)) { const e = new Error("already exists"); e.code = 6; throw e; } store.set(key, clone(data)); },
    async update(upd) { if (!store.has(key)) throw new Error(`not found: ${key}`); store.set(key, applyUpdate(store.get(key), upd)); },
    async delete() { store.delete(key); },
  };
}
const valueAt = (data, f) => f.split(".").reduce((v, k) => (v === undefined || v === null ? undefined : v[k]), data);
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
          const x = valueAt(data, f);
          if (op === "==") return x === v;
          if (op === "in") return v.includes(x);
          if (op === "<=") return x !== undefined && x !== null && x <= v;
          if (op === "<") return x !== undefined && x !== null && x < v;
          if (op === ">=") return x !== undefined && x !== null && x >= v;
          if (op === ">") return x !== undefined && x !== null && x > v;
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
let txQueue = Promise.resolve();
const fakeDb = {
  collection: (coll) => ({
    doc: (id) => docRef(coll, id === undefined ? `auto${++autoId}` : id),
    where: (...a) => query(coll).where(...a),
    async add(data) { const id = `add${++autoId}`; store.set(`${coll}/${id}`, clone(data)); return { id }; },
  }),
  runTransaction(fn) {
    const tx = { get: (ref) => ref.get(), update: (ref, u) => ref.update(u), set: (ref, d) => ref.set(d), delete: (ref) => ref.delete() };
    const result = txQueue.then(() => fn(tx));
    txQueue = result.catch(() => null);
    return result;
  },
  batch() {
    const ops = [];
    return { update: (ref, u) => ops.push(() => ref.update(u)), set: (ref, d) => ops.push(() => ref.set(d)), commit: async () => { for (const op of ops) await op(); } };
  },
};

// ---- stubs ----
function stub(rel, exports_) {
  const abs = require.resolve(path.join(__dirname, rel));
  require.cache[abs] = { id: abs, filename: abs, loaded: true, exports: exports_ };
}
const users = new Map();
const fakeAuth = {
  async getUserByEmail(email) { for (const u of users.values()) if (u.email === email) return { ...u }; const e = new Error("no user"); e.code = "auth/user-not-found"; throw e; },
  async createUser({ email }) { const uid = `u${users.size + 1}`; users.set(uid, { uid, email, customClaims: {} }); return { uid, email }; },
  async getUser(uid) { return { ...users.get(uid) }; },
  async setCustomUserClaims(uid, claims) { users.get(uid).customClaims = claims; },
};
stub("../src/lib/admin.js", { db: fakeDb, admin: { auth: () => fakeAuth } });
require.cache[require.resolve("firebase-admin/firestore")] = { id: "x", filename: "x", loaded: true, exports: { FieldValue } };
{
  const hooks = require("../src/billing/hooks.js");
  hooks.checkCanSend = async () => {};
  hooks.checkNotLocked = async () => {};
  hooks.chargePremiumAction = async () => {};
}
stub("../src/lib/rateLimit.js", { enforceRateLimit: async () => {} });
stub("../src/lib/credentialsStore.js", { getTwilioCredDoc: async () => ({ default_country_code: "1" }), getEmailSettingsDoc: async () => ({}) });
stub("../src/twilioMessaging.js", { deliverSms: async () => ({ sid: "SM1", formattedTo: "+1", isWhatsApp: false }) });
stub("../src/mailbox.js", { MAILBOX_SECRETS: [], resolveSendingMailbox: async () => null, sendFromMailbox: async () => ({}) });
stub("../src/email.js", { resolveDefaultSender: async () => ({ name: "T", email: "t@x.com", hasSendGrid: true }), sendEmailInternal: async () => ({ success: true }) });

const engine = require("../src/automation/engine");
const runner = require("../src/automation/runner");
const triggers = require("../src/automation/triggers");
const sweeps = require("../src/automation/sweeps");
const emit = require("../src/automation/emit");
const smartListEval = require("../src/automation/smartListEval");
const T = engine.TRIGGER_TYPES;

function reset() {
  store.clear();
  store.set("SubAccount/s1", { agency_id: "ag1", name: "Sub One", timezone: "America/New_York" });
  store.set("Users/owner", { email: "owner@x.com", status: "active", agency_id: "ag1", role: "agency_owner" });
  store.set("Contact/c1", { sub_account_id: "s1", first_name: "Jane", last_name: "Roe", email: "jane@x.com", phone: "+15551230000", tags: ["vip"], status: "lead" });
}
const tag = (id, t) => ({ id, kind: "action", type: "add_tag", config: { tag: t } });
const wf = (over = {}) => ({
  id: "w1", sub_account_id: "s1", name: "WF", status: "active", owner_uid: "owner",
  triggers: [{ id: "t", type: "contact_created", config: {} }], steps: [tag("a", "done")], settings: { allow_reenrollment: true }, ...over,
});
const putWf = (w) => store.set(`Automation/${w.id}`, { ...w, trigger_types: w.trigger_types || [...new Set(w.triggers.map((t) => t.type))] });
const runs = () => [...store.entries()].filter(([k]) => k.startsWith("AutomationRun/")).map(([k, v]) => ({ id: k.split("/")[1], ...v }));
const m = (type, config = {}, id = "t") => ({ id, type, config });

// =============================================================================================== engine: events

test("customer replied: body, intent (yes / no / stop-like), opt-out flag; filters for channel, keywords, intent, opt-outs", () => {
  assert.strictEqual(engine.classifyReplyIntent("Yes please!"), "yes");
  assert.strictEqual(engine.classifyReplyIntent("ok 👍"), "yes");
  assert.strictEqual(engine.classifyReplyIntent("Nope"), "no");
  assert.strictEqual(engine.classifyReplyIntent("STOP"), "stop");
  assert.strictEqual(engine.classifyReplyIntent("please stop texting me"), "stop");
  assert.strictEqual(engine.classifyReplyIntent("yes I would like to know more about the price and the dates"), "");
  assert.strictEqual(engine.classifyReplyIntent("anything", true), "stop");

  const msg = (over) => engine.detectActivityEvents("m1", null, { sub_account_id: "s1", contact_id: "c1", type: "sms", direction: "inbound", description: "What is the price?", ...over })[0];
  const ev = msg();
  assert.strictEqual(ev.type, T.INBOUND_MESSAGE_RECEIVED);
  assert.deepStrictEqual(ev.payload, { channel: "sms", body: "What is the price?" });
  assert.ok(engine.triggerMatches(m(T.INBOUND_MESSAGE_RECEIVED, { keywords: "price, quote" }), ev));
  assert.ok(!engine.triggerMatches(m(T.INBOUND_MESSAGE_RECEIVED, { keywords: "pri" }), ev), "whole words only");
  assert.ok(!engine.triggerMatches(m(T.INBOUND_MESSAGE_RECEIVED, { channel: "email" }), ev));
  const yes = msg({ description: "Yes" });
  assert.ok(engine.triggerMatches(m(T.INBOUND_MESSAGE_RECEIVED, { intent: "yes" }), yes));
  assert.ok(!engine.triggerMatches(m(T.INBOUND_MESSAGE_RECEIVED, { intent: "no" }), yes));
  const stop = msg({ description: "STOP", opt_keyword: "stop" });
  assert.deepStrictEqual(stop.payload, { channel: "sms", body: "STOP", intent: "stop", opt_out: true });
  assert.ok(engine.triggerMatches(m(T.INBOUND_MESSAGE_RECEIVED, {}), stop), "old triggers (no setting) still see opt-outs");
  assert.ok(!engine.triggerMatches(m(T.INBOUND_MESSAGE_RECEIVED, { exclude_opt_out: true }), stop));
  assert.ok(engine.triggerMatches(m(T.INBOUND_MESSAGE_RECEIVED, { exclude_opt_out: true, intent: "stop" }), stop), "asking for stop-like replies wins");
  const email = engine.detectActivityEvents("m2", null, { sub_account_id: "s1", contact_id: "c1", type: "email", direction: "inbound", description: "Sure\n\nOn Monday someone wrote..." })[0];
  assert.strictEqual(email.payload.intent, "yes", "email intent reads the first line");
});

test("notes: added / changed (text only), with keyword filter; workflow and system notes never fire", () => {
  const base = { sub_account_id: "s1", contact_id: "c1", type: "note", title: "Note", description: "Called, wants a quote" };
  const added = engine.detectActivityEvents("n1", null, base);
  assert.deepStrictEqual(added.map((e) => e.type), [T.NOTE_ADDED]);
  assert.ok(engine.triggerMatches(m(T.NOTE_ADDED, { keywords: "quote" }), added[0]));
  assert.ok(!engine.triggerMatches(m(T.NOTE_ADDED, { keywords: "invoice" }), added[0]));
  assert.deepStrictEqual(engine.detectActivityEvents("n1", base, { ...base, is_pinned: true }), [], "pinning is not a change");
  assert.deepStrictEqual(engine.detectActivityEvents("n1", base, { ...base, description: "Sent the quote" }).map((e) => e.type), [T.NOTE_CHANGED]);
  for (const sys of [{ automation_id: "w1" }, { sender_name: "System" }, { owner_name: "Trigger link" }, { title: "Contact Updated" }, { title: "SMS opt-out" }]) {
    assert.deepStrictEqual(engine.detectActivityEvents("n2", null, { ...base, ...sys }), [], JSON.stringify(sys));
  }
});

test("tasks: completed via status or completed flag, assignee / keyword filters, legacy Task docs", () => {
  const task = { sub_account_id: "s1", contact_id: "c1", type: "task", title: "Send contract", status: "pending", assigned_to: "u1", due_date: "2026-11-20" };
  const added = engine.detectActivityEvents("k1", null, task)[0];
  assert.deepStrictEqual(added.payload, { title: "Send contract", due_date: "2026-11-20", assigned_to: "u1" });
  assert.ok(engine.triggerMatches(m(T.TASK_ADDED, { assigned_to: "u1", keywords: "contract" }), added));
  assert.ok(!engine.triggerMatches(m(T.TASK_ADDED, { assigned_to: "u2" }), added));
  assert.deepStrictEqual(engine.detectActivityEvents("k1", task, { ...task, completed: true }).map((e) => e.type), [T.TASK_COMPLETED]);
  assert.deepStrictEqual(engine.detectActivityEvents("k1", { ...task, completed: true }, { ...task, status: "completed", completed: true }), [], "already done");
  const legacy = engine.legacyTaskCompletedEvent("L1", { sub_account_id: "s1", contact_id: "c1", title: "Old", status: "completed" });
  assert.strictEqual(legacy.type, T.TASK_COMPLETED);
  assert.strictEqual(legacy.collection, "Task");
  assert.strictEqual(engine.legacyTaskCompletedEvent("L2", { sub_account_id: "s1", contact_id: "c1", status: "pending" }), null);
});

test("contact assigned user changed: new owner / removed, with to / from filters", () => {
  const ev = engine.detectContactEvents("c1", { sub_account_id: "s1", assigned_to: "u1" }, { sub_account_id: "s1", assigned_to: "u2" }).find((e) => e.type === T.CONTACT_ASSIGNED);
  assert.deepStrictEqual(ev.payload, { from: "u1", to: "u2" });
  assert.ok(engine.triggerMatches(m(T.CONTACT_ASSIGNED, { user_id: "u2" }), ev));
  assert.ok(engine.triggerMatches(m(T.CONTACT_ASSIGNED, { from_user_id: "u1" }), ev));
  assert.ok(!engine.triggerMatches(m(T.CONTACT_ASSIGNED, { user_id: "u1" }), ev));
  const cleared = engine.detectContactEvents("c1", { sub_account_id: "s1", assigned_to: "u1" }, { sub_account_id: "s1", assigned_to: "" }).find((e) => e.type === T.CONTACT_ASSIGNED);
  assert.deepStrictEqual(cleared.payload, { from: "u1", to: "" });
  assert.ok(!engine.detectContactEvents("c1", { sub_account_id: "s1", city: "A" }, { sub_account_id: "s1", city: "B" }).some((e) => e.type === T.CONTACT_ASSIGNED));
});

test("appointments: calendar / type in the payload; calendar, type and status filters", () => {
  const appt = { sub_account_id: "s1", contact_id: "c1", status: "scheduled", type: "call", booking_calendar_id: "cal1", start_time: "2026-11-20T15:00:00Z" };
  const created = engine.detectAppointmentEvents("a1", null, appt)[0];
  assert.deepStrictEqual(created.payload, { status: "scheduled", calendar_id: "cal1", appointment_type: "call", start_time: "2026-11-20T15:00:00Z" });
  assert.ok(engine.triggerMatches(m(T.APPOINTMENT_CREATED, { calendar_id: "cal1", appointment_type: "call" }), created));
  assert.ok(!engine.triggerMatches(m(T.APPOINTMENT_CREATED, { calendar_id: "cal2" }), created));
  assert.ok(engine.triggerMatches(m(T.APPOINTMENT_CREATED, {}), created));
  const done = engine.detectAppointmentEvents("a1", appt, { ...appt, status: "completed" })[0];
  assert.ok(engine.triggerMatches(m(T.APPOINTMENT_STATUS_CHANGED, { status: "completed", calendar_id: "cal1" }), done));
  assert.ok(!engine.triggerMatches(m(T.APPOINTMENT_STATUS_CHANGED, { status: "completed", calendar_id: "cal9" }), done));
  const legacyCal = engine.detectAppointmentEvents("a2", null, { sub_account_id: "s1", contact_id: "c1", calendar_id: "old" })[0];
  assert.strictEqual(legacyCal.payload.calendar_id, "old");
});

test("forms and surveys: answer filters; surveys also fire survey_submitted", () => {
  const sub = { sub_account_id: "s1", contact_id: "c1", form_id: "f1", answers: { q1: "New project", q2: ["A", "B"], q3: "" }, form_kind: "survey" };
  const events = engine.detectFormSubmissionEvents("fs1", null, sub);
  assert.deepStrictEqual(events.map((e) => e.type), [T.FORM_SUBMITTED, T.SURVEY_SUBMITTED]);
  const [form, survey] = events;
  assert.ok(engine.triggerMatches(m(T.FORM_SUBMITTED, { form_id: "f1", answer_field: "q1", answer_value: "new project" }), form));
  assert.ok(!engine.triggerMatches(m(T.FORM_SUBMITTED, { answer_field: "q1", answer_value: "support" }), form));
  assert.ok(engine.triggerMatches(m(T.SURVEY_SUBMITTED, { answer_field: "q2", answer_value: "b" }), survey), "checkbox answers");
  assert.ok(engine.triggerMatches(m(T.SURVEY_SUBMITTED, { answer_field: "q1", answer_operator: "contains", answer_value: "proj" }), survey));
  assert.ok(engine.triggerMatches(m(T.SURVEY_SUBMITTED, { answer_field: "q3", answer_operator: "is_empty" }), survey));
  assert.ok(engine.triggerMatches(m(T.SURVEY_SUBMITTED, { answer_field: "q1", answer_operator: "not_equals", answer_value: "x" }), survey));
  assert.deepStrictEqual(engine.detectFormSubmissionEvents("fs2", null, { ...sub, form_kind: "form" }).map((e) => e.type), [T.FORM_SUBMITTED]);
});

test("payments: order submitted, refunds (full / partial), amount ranges; invoices sent / paid / overdue", () => {
  const tx = { account_id: "s1", customer_email: "Jane@x.com", amount_cents: 5000, source: "link", source_id: "pl1", status: "processing" };
  const paid = engine.detectPaymentEvents("p1", tx, { ...tx, status: "succeeded" });
  assert.deepStrictEqual(paid.map((e) => e.type), [T.PAYMENT_RECEIVED, T.ORDER_SUBMITTED]);
  assert.strictEqual(paid[0].contactEmail, "jane@x.com");
  assert.ok(engine.triggerMatches(m(T.PAYMENT_RECEIVED, { min_amount: "20", max_amount: "60" }), paid[0]));
  assert.ok(!engine.triggerMatches(m(T.PAYMENT_RECEIVED, { max_amount: "40" }), paid[0]));
  assert.ok(engine.triggerMatches(m(T.ORDER_SUBMITTED, { link_id: "pl1" }), paid[1]));
  assert.ok(!engine.triggerMatches(m(T.ORDER_SUBMITTED, { link_id: "pl2" }), paid[1]));
  assert.deepStrictEqual(engine.detectPaymentEvents("p2", null, { ...tx, source: "invoice", status: "succeeded" }).map((e) => e.type), [T.PAYMENT_RECEIVED]);
  const part = engine.detectPaymentEvents("p1", { ...tx, status: "succeeded" }, { ...tx, status: "partially_refunded", refunded_cents: 1000 });
  assert.deepStrictEqual(part.map((e) => [e.type, e.payload.amount_cents, e.payload.full]), [[T.PAYMENT_REFUNDED, 1000, false]]);
  const full = engine.detectPaymentEvents("p1", { ...tx, status: "partially_refunded", refunded_cents: 1000 }, { ...tx, status: "refunded", refunded_cents: 5000 })[0];
  assert.deepStrictEqual([full.payload.amount_cents, full.payload.full], [4000, true]);
  assert.ok(engine.triggerMatches(m(T.PAYMENT_REFUNDED, { refund_type: "full" }), full));
  assert.ok(!engine.triggerMatches(m(T.PAYMENT_REFUNDED, { refund_type: "partial" }), full));
  assert.deepStrictEqual(engine.detectPaymentEvents("p1", { ...tx, status: "refunded", refunded_cents: 5000 }, { ...tx, status: "refunded", refunded_cents: 5000, note: "x" }), []);

  const inv = { account_id: "s1", contact_id: "c1", number: "INV-1", total_cents: 9900, due_date: "2026-11-10", status: "draft" };
  assert.deepStrictEqual(engine.detectInvoiceEvents("i1", inv, { ...inv, status: "sent" }).map((e) => e.type), [T.INVOICE_SENT]);
  assert.deepStrictEqual(engine.detectInvoiceEvents("i1", { ...inv, status: "sent" }, { ...inv, status: "sent", last_sent_at: "x" }), [], "a resend is not a new send");
  assert.deepStrictEqual(engine.detectInvoiceEvents("i1", { ...inv, status: "sent" }, { ...inv, status: "paid" }).map((e) => e.type), [T.INVOICE_PAID]);
  assert.ok(!engine.triggerMatches(m(T.INVOICE_PAID, { min_amount: "100" }), engine.detectInvoiceEvents("i1", { ...inv, status: "sent" }, { ...inv, status: "paid" })[0]));
  const overdue = engine.overdueInvoiceEvent("i1", { ...inv, status: "sent" }, "2026-11-17");
  assert.strictEqual(overdue.payload.days_overdue, 7);
  assert.ok(engine.triggerMatches(m(T.INVOICE_OVERDUE, { days: 7 }), overdue));
  assert.ok(!engine.triggerMatches(m(T.INVOICE_OVERDUE, { days: 8 }), overdue));
  assert.strictEqual(engine.overdueInvoiceEvent("i1", { ...inv, status: "sent" }, "2026-11-10"), null, "due today is not overdue");
  assert.strictEqual(engine.overdueInvoiceEvent("i1", { ...inv, status: "paid" }, "2026-11-17"), null);
});

test("subscriptions, memberships, reviews: events and filters", () => {
  const sub = { account_id: "s1", contact_id: "c1", product_id: "prod1", product_name: "Gold", price_cents: 2000, status: "active" };
  assert.deepStrictEqual(engine.detectSubscriptionEvents("sb1", null, sub).map((e) => e.type), [T.SUBSCRIPTION_CREATED]);
  const cancelled = engine.detectSubscriptionEvents("sb1", sub, { ...sub, status: "canceled" });
  assert.deepStrictEqual(cancelled.map((e) => e.type), [T.SUBSCRIPTION_CANCELLED]);
  assert.deepStrictEqual(engine.detectSubscriptionEvents("sb1", { ...sub, status: "canceled" }, { ...sub, status: "canceled" }), []);
  assert.ok(engine.triggerMatches(m(T.SUBSCRIPTION_CANCELLED, { product_id: "prod1" }), cancelled[0]));
  assert.ok(!engine.triggerMatches(m(T.SUBSCRIPTION_CANCELLED, { product_id: "prod2" }), cancelled[0]));

  const granted = engine.membershipEvent("granted", { subAccountId: "s1", member: { id: "m1", email: "A@x.com" }, offer: { id: "o1", name: "Course" }, source: "purchase" });
  assert.strictEqual(granted.type, T.MEMBERSHIP_GRANTED);
  assert.strictEqual(granted.contactEmail, "a@x.com");
  assert.ok(engine.triggerMatches(m(T.MEMBERSHIP_GRANTED, { offer_id: "o1" }), granted));
  assert.ok(!engine.triggerMatches(m(T.MEMBERSHIP_GRANTED, { offer_id: "o2" }), granted));
  assert.strictEqual(engine.membershipEvent("revoked", { subAccountId: "s1", member: { id: "m1" }, offer: { id: "o1" } }).type, T.MEMBERSHIP_REVOKED);

  const review = engine.reviewReceivedEvent("r1", { sub_account_id: "s1", rating: 2, platform: "google", reviewer_name: "Bo", review_text: "Slow" });
  assert.deepStrictEqual(review.payload, { review_id: "r1", rating: 2, platform: "google", reviewer_name: "Bo", text: "Slow" });
  assert.ok(engine.triggerMatches(m(T.REVIEW_RECEIVED, { max_rating: "3" }), review));
  assert.ok(!engine.triggerMatches(m(T.REVIEW_RECEIVED, { min_rating: "4" }), review));
  assert.ok(!engine.triggerMatches(m(T.REVIEW_RECEIVED, { platform: "yelp" }), review));
});

test("sweep-fired triggers only match their own trigger; birthday offsets match exactly (old birthday events = day 0)", () => {
  assert.ok(engine.triggerMatches(m(T.SCHEDULER, {}, "a"), { type: T.SCHEDULER, payload: { trigger_id: "a" } }));
  assert.ok(!engine.triggerMatches(m(T.SCHEDULER, {}, "b"), { type: T.SCHEDULER, payload: { trigger_id: "a" } }));
  assert.ok(!engine.triggerMatches(m(T.TASK_DUE_REMINDER, {}), { type: T.TASK_DUE_REMINDER, payload: {} }));
  assert.ok(engine.triggerMatches(m(T.BIRTHDAY_REMINDER, {}), { type: T.BIRTHDAY_REMINDER, payload: { year: 2026 } }));
  assert.ok(engine.triggerMatches(m(T.BIRTHDAY_REMINDER, { days_before: 3 }), { type: T.BIRTHDAY_REMINDER, payload: { days_before: 3 } }));
  assert.ok(!engine.triggerMatches(m(T.BIRTHDAY_REMINDER, { days_before: 3 }), { type: T.BIRTHDAY_REMINDER, payload: { days_before: 0 } }));
  // email filters (engine already had them; the builder exposes workflow + kind now)
  const open = { type: T.EMAIL_OPENED, payload: { campaign_id: "", source: "workflow", workflow_id: "w9" } };
  assert.ok(engine.triggerMatches(m(T.EMAIL_OPENED, { workflow_id: "w9", source: "workflow" }), open));
  assert.ok(!engine.triggerMatches(m(T.EMAIL_OPENED, { source: "campaign" }), open));
});

// =============================================================================================== conditions

test("conditions: nested AND / OR groups (3 levels), old flat lists unchanged, empty groups ignored, too-deep groups never pass", () => {
  const ctx = { contact: { tags: ["vip"], status: "lead", city: "Pune" } };
  const row = (field, operator, value) => ({ field, operator, value });
  // vip AND (status customer OR city Pune)
  const nested = [row("contact.tags", "has_tag", "vip"), { kind: "group", match: "any", conditions: [row("contact.status", "equals", "customer"), row("contact.city", "equals", "pune")] }];
  assert.strictEqual(engine.evaluateConditions(nested, "all", ctx), true);
  assert.strictEqual(engine.evaluateConditions(nested, "all", { contact: { ...ctx.contact, city: "Delhi" } }), false);
  // group in a group (level 3)
  const deep = [{ kind: "group", match: "all", conditions: [row("contact.tags", "has_tag", "vip"), { kind: "group", match: "any", conditions: [row("contact.city", "equals", "x"), row("contact.city", "equals", "pune")] }] }];
  assert.strictEqual(engine.evaluateConditions(deep, "all", ctx), true);
  // a 4th level is never evaluated as true (and does not count as a condition)
  const tooDeep = [{ kind: "group", conditions: [{ kind: "group", conditions: [{ kind: "group", conditions: [row("contact.tags", "has_tag", "vip")] }] }] }];
  assert.strictEqual(engine.realConditions(tooDeep).length, 1, "it still counts as a condition (so a filter is never silently dropped) ...");
  assert.strictEqual(engine.evaluateConditions(tooDeep, "all", ctx), false, "... and never passes");
  assert.strictEqual(engine.evaluateCondition({ kind: "group", conditions: [{ kind: "group", conditions: [{ kind: "group", conditions: [row("contact.tags", "has_tag", "vip")] }] }] }, ctx), false);
  // empty groups don't count
  assert.strictEqual(engine.realConditions([{ kind: "group", conditions: [] }, row("contact.tags", "", "")]).length, 0);
  assert.strictEqual(engine.evaluateConditions([{ kind: "group", conditions: [] }], "all", ctx), true);
  // flat old-style lists
  assert.strictEqual(engine.evaluateConditions([row("contact.tags", "has_tag", "vip"), row("contact.status", "equals", "customer")], "any", ctx), true);
  // If / Else and goals use the same rules
  const node = { branches: [{ id: "b1", conditions: [{ kind: "group", match: "any", conditions: [row("contact.status", "equals", "customer")] }] }, { id: "b2", conditions: nested }] };
  assert.strictEqual(engine.chooseBranch(node, ctx), "b2");
  assert.strictEqual(engine.goalMet({ config: { conditions: [{ kind: "group", conditions: [row("contact.tags", "has_tag", "vip")] }] } }, ctx), true);
  assert.strictEqual(engine.goalMet({ config: { conditions: [{ kind: "group", conditions: [] }] } }, ctx), false);
});

test("conditions: date operators by calendar day in the sub-account time zone", () => {
  const now = Date.UTC(2026, 10, 18, 3, 30); // 22:30 on Nov 17 in New York
  const ctx = (v) => ({ contact: { custom_fields: { renew: v }, date_of_birth: v, created_date: v }, now, timeZone: "America/New_York" });
  const c = (op, value, field = "contact.custom_fields.renew") => ({ field, operator: op, value });
  assert.ok(engine.evaluateCondition(c("date_on", "today"), ctx("2026-11-17")), "today is still Nov 17 in New York");
  assert.ok(engine.evaluateCondition(c("date_on", "2026-11-17"), ctx("2026-11-18T02:00:00Z")), "an instant is read in the time zone");
  assert.ok(engine.evaluateCondition(c("date_before", "2026-11-20"), ctx("2026-11-19")));
  assert.ok(!engine.evaluateCondition(c("date_before", "2026-11-19"), ctx("2026-11-19")));
  assert.ok(engine.evaluateCondition(c("date_after", "2026-11-18"), ctx("2026-11-19")));
  assert.ok(engine.evaluateCondition(c("within_last_days", "7"), ctx("2026-11-10")));
  assert.ok(!engine.evaluateCondition(c("within_last_days", "7"), ctx("2026-11-09")));
  assert.ok(!engine.evaluateCondition(c("within_last_days", "7"), ctx("2026-11-18")), "the future is not 'in the last'");
  assert.ok(engine.evaluateCondition(c("within_next_days", "3"), ctx("2026-11-20")));
  assert.ok(!engine.evaluateCondition(c("within_next_days", "3"), ctx("2026-11-21")));
  assert.ok(engine.evaluateCondition(c("date_on", "2026-11-17"), ctx({ seconds: Date.UTC(2026, 10, 17, 12) / 1000 })), "Firestore timestamps");
  assert.ok(!engine.evaluateCondition(c("date_before", "2026-11-20"), ctx("")), "no date never passes");
  assert.ok(engine.evaluateCondition(c("is_empty", ""), ctx("")));
  assert.ok(engine.evaluateCondition(c("date_on", "2026-11-17", "contact.date_added"), ctx("2026-11-17T15:00:00Z")), "contact.date_added = created_date");
  assert.ok(engine.evaluateCondition(c("date_before", "2000-01-01", "contact.date_of_birth"), ctx("1990-05-02")));
});

test("conditions: numeric operators, 'is in workflow', appointment fields", () => {
  const ctx = { contact: { custom_fields: { score: "1,250" } }, activeWorkflowIds: ["w2"], appointment: { status: "confirmed", booking_calendar_id: "cal1", start_time: "2026-11-20T15:00:00Z" }, now: Date.UTC(2026, 10, 17, 12), timeZone: "UTC" };
  const c = (field, operator, value) => ({ field, operator, value });
  assert.ok(engine.evaluateCondition(c("contact.custom_fields.score", "greater_or_equal", "1250"), ctx));
  assert.ok(engine.evaluateCondition(c("contact.custom_fields.score", "less_or_equal", "1250.0"), ctx));
  assert.ok(engine.evaluateCondition(c("contact.custom_fields.score", "number_equals", "1250"), ctx));
  assert.ok(!engine.evaluateCondition(c("contact.custom_fields.score", "number_equals", ""), ctx));
  assert.ok(!engine.evaluateCondition(c("contact.custom_fields.missing", "less_or_equal", "5"), ctx), "blank is unknown, not 0");
  assert.ok(engine.evaluateCondition(c("contact.workflows", "is_in_workflow", "w2"), ctx));
  assert.ok(engine.evaluateCondition(c("contact.workflows", "not_in_workflow", "w3"), ctx));
  assert.ok(engine.evaluateCondition(c("contact.workflows", "is_in_workflow", "any"), ctx));
  assert.ok(engine.evaluateCondition(c("contact.workflows", "not_in_workflow", "any"), { contact: {} }), "no list loaded = in none");
  assert.ok(engine.evaluateCondition(c("appointment.calendar", "equals", "cal1"), ctx));
  assert.ok(engine.evaluateCondition(c("appointment.status", "equals", "confirmed"), ctx));
  assert.ok(engine.evaluateCondition(c("appointment.start_time", "within_next_days", "3"), ctx));
  assert.ok(engine.usesAppointment({ triggers: [{ type: "contact_created", conditions: [c("appointment.status", "equals", "x")] }], steps: [] }));
  assert.ok(engine.usesWorkflowMembership({ steps: [{ id: "g", kind: "if_else", branches: [{ id: "b", conditions: [{ kind: "group", conditions: [c("contact.workflows", "is_in_workflow", "w2")] }] }] }] }));
  assert.ok(!engine.usesWorkflowMembership({ steps: [] }));
  for (const op of ["greater_or_equal", "less_or_equal", "number_equals", "date_before", "date_after", "date_on", "within_last_days", "within_next_days", "is_in_workflow", "not_in_workflow"]) assert.ok(engine.OPERATORS.includes(op), op);
});

// =============================================================================================== goals

test("goalMatches: every goal event, its filters, and what never counts", () => {
  const ev = (type, payload) => ({ type, payload });
  assert.ok(engine.goalMatches({ goal_type: "tag_added", tag: "VIP" }, ev(T.TAG_ADDED, { tag: "vip" })));
  assert.ok(!engine.goalMatches({ goal_type: "tag_added", tag: "VIP" }, ev(T.TAG_ADDED, { tag: "lead" })));
  assert.ok(engine.goalMatches({ goal_type: "tag_added" }, ev(T.TAG_ADDED, { tag: "any" })));
  assert.ok(engine.goalMatches({ goal_type: "email_opened", workflow_id: "w1" }, ev(T.EMAIL_OPENED, { workflow_id: "w1", source: "workflow" })));
  assert.ok(!engine.goalMatches({ goal_type: "email_opened", campaign_id: "cp1" }, ev(T.EMAIL_OPENED, { campaign_id: "cp2" })));
  assert.ok(engine.goalMatches({ goal_type: "email_clicked" }, ev(T.EMAIL_CLICKED, {})));
  assert.ok(!engine.goalMatches({ goal_type: "email_clicked" }, ev(T.EMAIL_OPENED, {})));
  assert.ok(engine.goalMatches({ goal_type: "appointment_booked", calendar_id: "cal1" }, ev(T.APPOINTMENT_CREATED, { calendar_id: "cal1" })));
  assert.ok(!engine.goalMatches({ goal_type: "appointment_booked", calendar_id: "cal1" }, ev(T.APPOINTMENT_CREATED, { calendar_id: "cal2" })));
  assert.ok(engine.goalMatches({ goal_type: "replied", channel: "sms" }, ev(T.INBOUND_MESSAGE_RECEIVED, { channel: "sms" })));
  assert.ok(!engine.goalMatches({ goal_type: "replied" }, ev(T.INBOUND_MESSAGE_RECEIVED, { channel: "sms", opt_out: true })), "STOP is not a reply");
  assert.ok(engine.goalMatches({ type: "form_submitted", form_id: "f1" }, ev(T.FORM_SUBMITTED, { form_id: "f1" })), "{ type } accepted too");
  assert.ok(engine.goalMatches({ goal_type: "opportunity_won", pipeline_id: "p1" }, ev(T.OPPORTUNITY_STATUS_CHANGED, { status: "won", pipeline_id: "p1" })));
  assert.ok(!engine.goalMatches({ goal_type: "opportunity_won" }, ev(T.OPPORTUNITY_STATUS_CHANGED, { status: "lost" })));
  assert.ok(!engine.goalMatches({ goal_type: "conditions" }, ev(T.TAG_ADDED, {})));
  assert.ok(!engine.goalMatches(null, ev(T.TAG_ADDED, {})));
  assert.deepStrictEqual([...engine.GOAL_EVENT_TRIGGERS].sort(), [T.APPOINTMENT_CREATED, T.EMAIL_CLICKED, T.EMAIL_OPENED, T.FORM_SUBMITTED, T.INBOUND_MESSAGE_RECEIVED, T.OPPORTUNITY_STATUS_CHANGED, T.TAG_ADDED].sort());
});

// =============================================================================================== pure schedule / dates

test("scheduleSlot: latest daily / weekly / monthly occurrence in the time zone (short months, DST)", () => {
  const now = Date.UTC(2026, 10, 17, 14, 5); // Tue Nov 17 09:05 New York
  const tz = "America/New_York";
  assert.deepStrictEqual(engine.scheduleSlot({ frequency: "daily", time: "09:00" }, now, tz), { at: Date.UTC(2026, 10, 17, 14, 0), key: "2026-11-17T09:00" });
  assert.strictEqual(engine.scheduleSlot({ frequency: "daily", time: "09:30" }, now, tz).key, "2026-11-16T09:30", "not yet today -> yesterday");
  assert.strictEqual(engine.scheduleSlot({ frequency: "weekly", weekdays: [1, 4], time: "08:00" }, now, tz).key, "2026-11-16T08:00");
  assert.strictEqual(engine.scheduleSlot({ frequency: "weekly", weekday: 2, time: "09:00" }, now, tz).key, "2026-11-17T09:00");
  assert.strictEqual(engine.scheduleSlot({ frequency: "monthly", month_day: 31, time: "09:00" }, now, tz).key, "2026-10-31T09:00");
  assert.strictEqual(engine.scheduleSlot({ frequency: "monthly", month_day: 31, time: "09:00" }, Date.UTC(2026, 2, 1, 15), tz).key, "2026-02-28T09:00", "short month: its last day");
  assert.strictEqual(engine.scheduleSlot({ frequency: "weekly", weekdays: [], time: "09:00" }, now, tz), null);
  assert.strictEqual(engine.scheduleSlot({ frequency: "hourly" }, now, tz), null);
  // DST: 09:00 New York is 13:00 UTC in summer
  assert.strictEqual(engine.scheduleSlot({ frequency: "daily", time: "09:00" }, Date.UTC(2026, 6, 1, 13, 1), tz).at, Date.UTC(2026, 6, 1, 13, 0));
});

test("date reminders and task due times", () => {
  assert.strictEqual(engine.dateReminderTarget("2026-11-17", { offset_days: 3, direction: "before" }), "2026-11-20");
  assert.strictEqual(engine.dateReminderTarget("2026-11-17", { offset_days: 3, direction: "after" }), "2026-11-14");
  assert.ok(engine.dateMatchesTarget("2026-11-20", "2026-11-20"));
  assert.ok(!engine.dateMatchesTarget("2025-11-20", "2026-11-20"), "exact date by default for custom fields");
  assert.ok(engine.dateMatchesTarget("2025-11-20", "2026-11-20", { everyYear: true }));
  assert.ok(engine.dateMatchesTarget("2000-02-29", "2027-02-28", { everyYear: true }), "Feb 29 in other years");
  assert.ok(engine.reminderEveryYear({ field: "date_of_birth" }));
  assert.ok(!engine.reminderEveryYear({ field: "custom_fields.x" }));
  assert.ok(engine.reminderEveryYear({ field: "custom_fields.x", every_year: "yes" }));
  const tz = "America/New_York";
  assert.strictEqual(engine.taskDueAt({ due_date: "2026-11-20" }, tz), Date.UTC(2026, 10, 20, 14, 0), "date only = 9:00 local");
  assert.strictEqual(engine.taskDueAt({ due_date: "2026-11-20", due_time: "17:30" }, tz), Date.UTC(2026, 10, 20, 22, 30));
  assert.strictEqual(engine.taskDueAt({ due_date: "2026-11-20T08:15" }, tz), Date.UTC(2026, 10, 20, 13, 15));
  assert.strictEqual(engine.taskDueAt({ due_date: "2026-11-20T08:15:00Z" }, tz), Date.UTC(2026, 10, 20, 8, 15));
  assert.ok(Number.isNaN(engine.taskDueAt({ due_date: "" }, tz)));
  assert.strictEqual(engine.taskReminderAt({ due_date: "2026-11-20" }, { amount: 2, unit: "hours" }, tz), Date.UTC(2026, 10, 20, 12, 0));
  assert.strictEqual(engine.taskReminderAt({ due_date: "2026-11-20" }, { amount: 0, unit: "days" }, tz), Date.UTC(2026, 10, 20, 14, 0));
});

test("webhook helpers: mapping (nested keys, tags, modes, external id), stored body, {{trigger.*}} values", () => {
  const body = { lead: { email: "A@X.com", score: 7, crm_id: "ext-9", tags: ["hot", "web"] }, "first name": "Ann", __proto_x: 1 };
  const out = engine.mapWebhookFields(body, [
    { key: "lead.email", field: "email" },
    { key: "lead.score", field: "custom_fields.score", mode: "if_empty" },
    { key: "lead.tags", field: "tags" },
    { key: "first name", field: "first_name" },
    { key: "lead.missing", field: "company" },
    { key: "lead.score", field: "password" },
  ], { key: "lead.crm_id", field: "custom_fields.crm_id" });
  assert.deepStrictEqual(out.values, [
    { field: "email", value: "A@X.com", mode: "overwrite" },
    { field: "custom_fields.score", value: "7", mode: "if_empty" },
    { field: "tags", value: ["hot", "web"], mode: "overwrite" },
    { field: "first_name", value: "Ann", mode: "overwrite" },
  ]);
  assert.deepStrictEqual([out.matchField, out.matchValue], ["custom_fields.crm_id", "ext-9"]);
  assert.deepStrictEqual(engine.mapWebhookFields(body, [], { key: "nope", field: "custom_fields.crm_id" }), { values: [], matchField: "", matchValue: "" });
  const kept = engine.sanitizeWebhookBody(body);
  assert.strictEqual(kept.__proto_x, undefined);
  assert.strictEqual(engine.sanitizeWebhookBody({ big: "x".repeat(2000), list: Array.from({ length: 50 }, () => "y".repeat(2000)) }), null, "too big to keep");
  const flat = engine.flattenTriggerPayload({ body: kept, rating: 4 }, "inbound_webhook");
  assert.strictEqual(flat["trigger.body.lead.email"], "A@X.com");
  assert.strictEqual(flat["trigger.body.lead.tags"], "hot, web");
  assert.strictEqual(flat["trigger.body.first name"], "Ann");
  assert.strictEqual(flat["trigger.rating"], "4");
  assert.strictEqual(flat["trigger.type"], "inbound_webhook");
});

// =============================================================================================== sweeps (fake Firestore)

test("birthday N days before + custom date reminder: queued at their local time, once per occasion, only their own trigger", async () => {
  reset();
  const now = Date.UTC(2026, 10, 17, 4, 0); // daily sweep, 04:00 UTC = 23:00 Nov 16 in New York
  store.set("Contact/c1", { ...store.get("Contact/c1"), date_of_birth: "1990-11-20", custom_fields: { renew: "2026-11-27" } });
  store.set("Contact/c2", { sub_account_id: "s1", first_name: "B", date_of_birth: "1990-11-17", tags: [] });
  putWf(wf({ id: "wb", triggers: [{ id: "tb3", type: "birthday_reminder", config: { days_before: 3, time: "10:30" } }, { id: "tb0", type: "birthday_reminder", config: {} }] }));
  putWf(wf({ id: "wd", triggers: [{ id: "td", type: "custom_date_reminder", config: { field: "custom_fields.renew", offset_days: 10, direction: "before", time: "08:00" } }] }));
  const out = await triggers.runBirthdayReminders({ now });
  assert.strictEqual(out.queued, 3);
  const byId = Object.fromEntries(runs().map((r) => [r.id, r]));
  // c1: birthday Nov 20, 3 days before = Nov 17 at 10:30 New York (15:30 UTC)
  assert.strictEqual(byId["birthday_2026_d3_c1_0_wb"].resume_at, "2026-11-17T15:30:00.000Z");
  assert.deepStrictEqual(byId["birthday_2026_d3_c1_0_wb"].trigger_payload, { trigger_id: "tb3", year: 2026, date: "2026-11-20", days_before: 3 });
  assert.strictEqual(byId["birthday_2026_d3_c1_0_wb"].trigger_id, "tb3");
  // c2: birthday today -> the on-the-day trigger, same run id as before
  assert.strictEqual(byId["birthday_2026_c2_0_wb"].resume_at, "2026-11-17T14:00:00.000Z");
  // renewal Nov 27, 10 days before = Nov 17 08:00 New York
  const dr = byId["datereminder_td_2026-11-27_c1_0_wd"];
  assert.strictEqual(dr.resume_at, "2026-11-17T13:00:00.000Z");
  assert.strictEqual(dr.trigger_type, T.CUSTOM_DATE_REMINDER);
  assert.strictEqual((await triggers.runBirthdayReminders({ now })).queued, 0, "a second sweep queues nothing new");
});

test("scheduler: fires once per slot for tagged contacts, honours the cap, skips a stale first slot, smart lists work", async () => {
  reset();
  store.set("Contact/c2", { sub_account_id: "s1", first_name: "B", tags: ["vip"] });
  store.set("Contact/c3", { sub_account_id: "s1", first_name: "C", tags: ["vip"] });
  store.set("Contact/c4", { sub_account_id: "s1", first_name: "D", tags: ["other"] });
  putWf(wf({ id: "ws", triggers: [{ id: "tsch", type: "scheduler", config: { frequency: "daily", time: "09:00", audience: "tag", tag: "vip", max_contacts: 2 } }] }));
  const at = Date.UTC(2026, 10, 17, 14, 0, 30); // 09:00:30 New York
  const first = await sweeps.runSchedulers({ now: at });
  assert.deepStrictEqual(first, { fired: 1, enrolled: 2 });
  assert.strictEqual(runs().length, 2, "capped at 2 contacts");
  assert.ok(runs().every((r) => r.status === "waiting" && r.queued && r.trigger_payload.slot === "2026-11-17T09:00"));
  const state = store.get(`${sweeps.SCHEDULE}/sched_ws_tsch`);
  assert.deepStrictEqual([state.last_slot, state.matched, state.capped], ["2026-11-17T09:00", 3, true]);
  assert.deepStrictEqual(await sweeps.runSchedulers({ now: at + 60000 }), { fired: 0, enrolled: 0 }, "same slot never fires twice");

  // a schedule published at 09:20 starts with the next occurrence
  reset();
  putWf(wf({ id: "ws2", triggers: [{ id: "t2", type: "scheduler", config: { frequency: "daily", time: "09:00", audience: "tag", tag: "vip" } }] }));
  assert.strictEqual((await sweeps.runSchedulers({ now: Date.UTC(2026, 10, 17, 14, 20) })).fired, 0);
  assert.strictEqual((await sweeps.runSchedulers({ now: Date.UTC(2026, 10, 18, 14, 0, 10) })).fired, 1, "next day fires");

  // smart list audience
  reset();
  store.set("Contact/c2", { sub_account_id: "s1", first_name: "B", status: "customer", tags: [] });
  store.set("SmartList/l1", { sub_account_id: "s1", name: "Customers", filters: { match: "all", groups: [{ match: "all", conditions: [{ field: "status", operator: "is", value: "customer" }] }] } });
  store.set("SmartList/other", { sub_account_id: "s2", name: "Theirs", filters: { match: "all", groups: [] } });
  putWf(wf({ id: "ws3", triggers: [{ id: "t3", type: "scheduler", config: { frequency: "daily", time: "09:00", audience: "smart_list", smart_list_id: "l1" } }] }));
  await sweeps.runSchedulers({ now: at });
  assert.deepStrictEqual(runs().map((r) => r.contact_id), ["c2"]);
  const aud = await sweeps.scheduleAudience("s1", { audience: "smart_list", smart_list_id: "other" }, 10, at);
  assert.strictEqual(aud.missing, true, "another sub-account's list is never used");
});

test("smart list evaluation (server copy): tags, numbers, dates, legacy lists, import lists", () => {
  const now = Date.UTC(2026, 10, 17);
  const c = { id: "c1", tags: ["VIP", "web"], status: "lead", custom_fields: { score: "12", renew: "2026-11-10" }, created_date: "2026-11-15T00:00:00Z" };
  const types = smartListEval.customFieldTypes([{ id: "score", field_type: "number" }, { id: "renew", field_type: "date" }]);
  const list = (conditions, match = "all") => ({ filters: { match: "all", groups: [{ match, conditions }] } });
  assert.ok(smartListEval.matchesSmartList(c, list([{ field: "tags", operator: "has_any", value: ["vip"] }]), types, now));
  assert.ok(smartListEval.matchesSmartList(c, list([{ field: "custom.score", operator: "gt", value: "10" }]), types, now));
  assert.ok(smartListEval.matchesSmartList(c, list([{ field: "custom.renew", operator: "before", value: "2026-11-11" }]), types, now));
  assert.ok(smartListEval.matchesSmartList(c, list([{ field: "created", operator: "within_last", value: "7" }]), types, now));
  assert.ok(!smartListEval.matchesSmartList(c, list([{ field: "status", operator: "is", value: "customer" }]), types, now));
  assert.ok(smartListEval.matchesSmartList(c, { status: "lead" }, types, now), "legacy flat list");
  assert.ok(smartListEval.matchesSmartList(c, { contact_ids: ["c1"] }, types, now), "import list");
  assert.ok(!smartListEval.matchesSmartList({ id: "c9" }, { contact_ids: ["c1"] }, types, now));
});

test("task due reminders: written with the task, fire at their time, skip completed tasks, follow a new due date", async () => {
  reset();
  putWf(wf({ id: "wt", triggers: [{ id: "tdue", type: "task_due_reminder", config: { amount: 1, unit: "hours" } }] }));
  const task = { type: "task", sub_account_id: "s1", contact_id: "c1", title: "Call back", status: "pending", due_date: "2026-11-20" };
  store.set("Activity/k1", task);
  const now = Date.UTC(2026, 10, 17, 12);
  assert.strictEqual(await sweeps.syncTaskReminders("k1", null, task, { now }), 1);
  const rid = sweeps.reminderDocId("k1", "wt", "tdue");
  assert.strictEqual(store.get(`${sweeps.SCHEDULE}/${rid}`).fire_at, "2026-11-20T13:00:00.000Z", "9:00 New York minus 1 hour");
  assert.strictEqual(await sweeps.syncTaskReminders("x", null, { type: "note", sub_account_id: "s1" }, { now }), 0, "other activity is ignored");
  assert.deepStrictEqual(await sweeps.fireTaskReminders({ now }), { fired: 0 }, "not yet");

  // re-scheduled: the reminder moves
  const moved = { ...task, due_date: "2026-11-21" };
  store.set("Activity/k1", moved);
  await sweeps.syncTaskReminders("k1", task, moved, { now });
  assert.strictEqual(store.get(`${sweeps.SCHEDULE}/${rid}`).fire_at, "2026-11-21T13:00:00.000Z");

  const at = Date.UTC(2026, 10, 21, 13, 0, 20);
  assert.deepStrictEqual(await sweeps.fireTaskReminders({ now: at }), { fired: 1 });
  const run = runs()[0];
  assert.strictEqual(run.trigger_type, T.TASK_DUE_REMINDER);
  assert.strictEqual(run.trigger_payload.title, "Call back");
  assert.ok(!store.has(`${sweeps.SCHEDULE}/${rid}`), "fired reminders are removed");

  // completed before its time: the reminder is removed, and a stale one never fires
  reset();
  putWf(wf({ id: "wt", triggers: [{ id: "tdue", type: "task_due_reminder", config: { amount: 0, unit: "hours" } }] }));
  store.set("Activity/k2", task);
  await sweeps.syncTaskReminders("k2", null, task, { now });
  const done = { ...task, status: "completed" };
  store.set("Activity/k2", done);
  await sweeps.syncTaskReminders("k2", task, done, { now });
  assert.ok(!store.has(`${sweeps.SCHEDULE}/${sweeps.reminderDocId("k2", "wt", "tdue")}`));
  store.set(`${sweeps.SCHEDULE}/stale`, { kind: "task_due", sub_account_id: "s1", automation_id: "wt", trigger_id: "tdue", record_id: "k2", record_collection: "Activity", contact_id: "c1", fire_at: "2026-11-20T14:00:00.000Z" });
  assert.deepStrictEqual(await sweeps.fireTaskReminders({ now: Date.UTC(2026, 10, 20, 14, 1) }), { fired: 0 });
  assert.strictEqual(runs().length, 0);
});

test("legacy Task docs: completing one fires task_completed once; re-opening resets it", async () => {
  reset();
  putWf(wf({ id: "wl", triggers: [{ id: "tc", type: "task_completed", config: {} }] }));
  const now = Date.UTC(2026, 10, 17, 12);
  const iso = (ms) => new Date(ms).toISOString();
  store.set("Task/L1", { sub_account_id: "s1", contact_id: "c1", title: "Old task", status: "completed", completed: true, updated_at: iso(now - 60000) });
  store.set("Task/L2", { sub_account_id: "s2", contact_id: "x", title: "Other sub", status: "completed", updated_at: iso(now - 60000) });
  assert.deepStrictEqual(await sweeps.sweepLegacyTasks({ now }), { fired: 1 });
  assert.deepStrictEqual(await sweeps.sweepLegacyTasks({ now: now + 60000 }), { fired: 0 }, "once");
  store.set("Task/L1", { ...store.get("Task/L1"), status: "pending", completed: false, updated_at: iso(now + 90000) });
  await sweeps.sweepLegacyTasks({ now: now + 120000 });
  assert.strictEqual(store.get("Task/L1").automation_completed_marker, null);
  store.set("Task/L1", { ...store.get("Task/L1"), status: "completed", completed: true, updated_at: iso(now + 150000) });
  assert.deepStrictEqual(await sweeps.sweepLegacyTasks({ now: now + 180000 }), { fired: 1 }, "completed again fires again");
  assert.strictEqual(runs().length, 2);
});

test("reviews: new reviews for a contact (by id or email) fire once, with the rating filter", async () => {
  reset();
  putWf(wf({ id: "wr", triggers: [{ id: "tr", type: "review_received", config: { max_rating: "3" } }] }));
  const now = Date.UTC(2026, 10, 17, 12);
  const iso = (ms) => new Date(ms).toISOString();
  store.set(`${sweeps.SCHEDULE}/review_cursor`, { kind: "review_cursor", last: iso(now - 60000) });
  store.set("Review/r1", { sub_account_id: "s1", reviewer_email: "JANE@x.com", rating: 2, platform: "google", review_text: "Slow", created_at: iso(now - 30000) });
  store.set("Review/r2", { sub_account_id: "s1", contact_id: "c1", rating: 5, created_at: iso(now - 20000) });
  store.set("Review/r3", { sub_account_id: "s1", reviewer_name: "Nobody", rating: 1, created_at: iso(now - 10000) });
  await sweeps.sweepNewReviews({ now });
  assert.deepStrictEqual(runs().map((r) => [r.contact_id, r.trigger_payload.rating]), [["c1", 2]], "5 stars filtered out; no contact = skipped");
  assert.ok(store.get("Review/r1").automation_triggered_at);
  await sweeps.sweepNewReviews({ now: now + 60000 });
  assert.strictEqual(runs().length, 1, "once per review");
});

test("overdue invoices: fire once when the configured days have passed (sub-account calendar date)", async () => {
  reset();
  putWf(wf({ id: "wo", triggers: [{ id: "to", type: "invoice_overdue", config: { days: 3 } }] }));
  store.set("PayInvoice/i1", { account_id: "s1", customer_email: "jane@x.com", number: "INV-7", total_cents: 1000, status: "sent", due_date: "2026-11-14" });
  store.set("PayInvoice/i2", { account_id: "s1", customer_email: "jane@x.com", number: "INV-8", total_cents: 1000, status: "sent", due_date: "2026-11-16" });
  store.set("PayInvoice/i3", { account_id: "s1", customer_email: "nobody@x.com", total_cents: 1000, status: "sent", due_date: "2026-10-01" });
  const now = Date.UTC(2026, 10, 17, 12);
  assert.deepStrictEqual(await sweeps.sweepOverdueInvoices({ now }), { fired: 1 });
  assert.deepStrictEqual(runs().map((r) => [r.record_id, r.trigger_payload.days_overdue]), [["i1", 3]]);
  assert.deepStrictEqual(await sweeps.sweepOverdueInvoices({ now: now + 86400000 }), { fired: 0 }, "i1 never again; i2 only 2 days late");
});

test("inbound webhook mapping: external id finds the contact without email / phone; overwrite vs only-if-empty; body kept", async () => {
  reset();
  store.set("Contact/c1", { ...store.get("Contact/c1"), custom_fields: { crm_id: "ext-1", plan: "basic" }, company: "Old Co" });
  putWf(wf({ triggers: [{ id: "t", type: "inbound_webhook", config: {
    mapping: [{ key: "account.plan", field: "custom_fields.plan", mode: "if_empty" }, { key: "account.company", field: "company", mode: "overwrite" }, { key: "labels", field: "tags" }],
    match_key: "account.id", match_field: "custom_fields.crm_id",
  } }] }));
  await require("../src/automation/workflowCallables").webhookUrlFor({ id: "w1", ...store.get("Automation/w1") });
  const secret = store.get("AutomationSecret/w1").secret;
  const call = async (body) => {
    const out = {};
    const res = { status(c) { out.code = c; return this; }, json(b) { out.body = b; return this; } };
    await triggers.handlers.automationWebhook({ method: "POST", path: `/w1/${secret}`, body }, res);
    return out;
  };
  const a = await call({ account: { id: "ext-1", plan: "pro", company: "New Co" }, labels: "paid, api" });
  assert.strictEqual(a.code, 200);
  assert.strictEqual(a.body.contact_id, "c1");
  const c1 = store.get("Contact/c1");
  assert.deepStrictEqual([c1.custom_fields.plan, c1.company], ["basic", "New Co"], "only-if-empty kept basic; overwrite changed the company");
  assert.ok(["vip", "paid", "api"].every((t) => c1.tags.includes(t)), JSON.stringify(c1.tags));
  const run = runs().find((r) => r.contact_id === "c1");
  assert.deepStrictEqual(run.trigger_payload.body.account, { id: "ext-1", plan: "pro", company: "New Co" });

  const b = await call({ account: { id: "ext-2", plan: "pro" } });
  assert.strictEqual(b.body.created, true, "an unknown external id creates the contact");
  assert.deepStrictEqual(store.get(`Contact/${b.body.contact_id}`).custom_fields, { plan: "pro", crm_id: "ext-2" });
  const bad = await call({ account: { plan: "pro" } });
  assert.strictEqual(bad.code, 400, "no email, phone or external id");
});

// =============================================================================================== emitters

test("emitters: payments report subscription created / cancelled; memberships report access granted / revoked", async () => {
  reset();
  const seen = [];
  emit.setSink(async (events, eventId) => { seen.push(...events.map((e) => [e.type, eventId, e.contactId || e.contactEmail])); return []; });
  try {
    const { createPaymentsService } = require("../src/billing/payments");
    store.set("PaySubscription/sb1", { account_id: "s1", contact_id: "c1", product_id: "p1", product_name: "Gold", price_cents: 900, status: "active", mode: "test" });
    const pay = createPaymentsService({ db: fakeDb, provider: {}, billing: {} });
    await pay.cancelSubscription("s1", "sb1");
    assert.deepStrictEqual(seen, [[T.SUBSCRIPTION_CANCELLED, "subscription_cancelled_sb1", "c1"]]);
    await emit.emitDocChange("PaySubscription", "sb2", null, { account_id: "s1", customer_email: "a@x.com", price_cents: 100, status: "trialing" });
    assert.deepStrictEqual(seen[1], [T.SUBSCRIPTION_CREATED, "subscription_created_sb2", "a@x.com"]);

    seen.length = 0;
    const memberships = require("../src/growth/memberships");
    memberships.welcomeDeps.send = async () => ({ success: true });
    memberships.deps.checkPlan = async () => {}; // grantAccess checks the memberships plan; this fixture has no billing
    store.set("Offer/o1", { sub_account_id: "s1", name: "Course", course_ids: [], status: "active" });
    const { memberId } = await memberships.grantAccess({ subAccount: { id: "s1" }, offer: { id: "o1", sub_account_id: "s1", name: "Course" }, email: "jane@x.com", sendWelcome: false });
    await memberships.grantAccess({ subAccount: { id: "s1" }, offer: { id: "o1", sub_account_id: "s1", name: "Course" }, email: "jane@x.com", sendWelcome: false });
    assert.deepStrictEqual(seen.map((s) => [s[0], s[2]]), [[T.MEMBERSHIP_GRANTED, "c1"]], "a repeated grant reports nothing");
    await memberships.revokeAccess({ accountId: "s1", memberId, offerId: "o1" });
    assert.deepStrictEqual(seen.map((s) => s[0]), [T.MEMBERSHIP_GRANTED, T.MEMBERSHIP_REVOKED]);
  } finally {
    emit.setSink(null);
  }
  assert.strictEqual(emit.enabled(), Boolean(process.env.K_SERVICE || process.env.FUNCTION_TARGET || process.env.FUNCTIONS_EMULATOR), "outside Cloud Functions it does nothing");
});
