/**
 * Membership course-progress workflow triggers: membership_lesson_completed / membership_course_completed (engine
 * events + course / lesson filters) and emit.emitMembership's deterministic event ids (a retried report never enrolls
 * twice; without an id every report is a new event, as before).
 * Run with: cd functions && node --test test/membership-triggers.test.js
 */
const test = require("node:test");
const assert = require("node:assert");
const path = require("node:path");

// ---- in-memory Firestore (enough for emit -> runner.processEvents -> enroll / add_tag) ----
const store = new Map();
const INC = Symbol("inc");
const FieldValue = { increment: (n) => ({ [INC]: n }), delete: () => ({ del: true }), arrayUnion: (...v) => ({ union: v }), serverTimestamp: () => new Date().toISOString() };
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
      for (const key of [...store.keys()].filter((k) => k.startsWith(`${coll}/`)).sort()) {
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
    const tx = { get: (ref) => ref.get(), update: (ref, u) => ref.update(u), set: (ref, d) => ref.set(d), create: (ref, d) => ref.create(d), delete: (ref) => ref.delete() };
    const result = txQueue.then(() => fn(tx));
    txQueue = result.catch(() => null);
    return result;
  },
  batch() {
    const ops = [];
    return { update: (ref, u) => ops.push(() => ref.update(u)), set: (ref, d) => ops.push(() => ref.set(d)), commit: async () => { for (const op of ops) await op(); } };
  },
};

function stub(rel, exports_) {
  const abs = require.resolve(path.join(__dirname, rel));
  require.cache[abs] = { id: abs, filename: abs, loaded: true, exports: exports_ };
}
stub("../src/lib/admin.js", { db: fakeDb, admin: { auth: () => ({}) } });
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
const emit = require("../src/automation/emit");
const T = engine.TRIGGER_TYPES;

const member = { id: "m1", contact_id: "c1", email: "Jane@X.com" };
const lessonDone = (over = {}) => engine.membershipEvent("lesson_completed", { subAccountId: "s1", member, course_id: "co1", lesson_id: "le1", offer_id: null, progress_pct: 40, ...over });
const courseDone = (over = {}) => engine.membershipEvent("course_completed", { subAccountId: "s1", member, course_id: "co1", offer_id: "o1", progress_pct: 100, ...over });
const trig = (type, config = {}) => ({ id: "t", type, config });

// =============================================================================================== engine

test("both triggers are backend trigger types", () => {
  assert.strictEqual(T.MEMBERSHIP_LESSON_COMPLETED, "membership_lesson_completed");
  assert.strictEqual(T.MEMBERSHIP_COURSE_COMPLETED, "membership_course_completed");
  assert.ok(engine.VALID_TRIGGERS.has("membership_lesson_completed"));
  assert.ok(engine.VALID_TRIGGERS.has("membership_course_completed"));
});

test("lesson / course completed events: payload, the member's contact, course + lesson required", () => {
  const ev = lessonDone();
  assert.strictEqual(ev.type, T.MEMBERSHIP_LESSON_COMPLETED);
  assert.deepStrictEqual([ev.subAccountId, ev.contactId, ev.contactEmail, ev.collection, ev.recordId], ["s1", "c1", "jane@x.com", "Member", "m1"]);
  assert.deepStrictEqual(ev.payload, { course_id: "co1", course_name: "", offer_id: "", member_id: "m1", progress_pct: 40, lesson_id: "le1", lesson_name: "" });

  const done = courseDone();
  assert.strictEqual(done.type, T.MEMBERSHIP_COURSE_COMPLETED);
  assert.deepStrictEqual(done.payload, { course_id: "co1", course_name: "", offer_id: "o1", member_id: "m1", progress_pct: 100 });
  assert.ok(!("lesson_id" in done.payload), "the course event has no lesson");

  // the full trigger type works as the kind; docs / camelCase work too; names are kept
  const alt = engine.membershipEvent(T.MEMBERSHIP_LESSON_COMPLETED, { subAccountId: "s1", member, course: { id: "co2", title: "Yoga" }, lesson: { id: "le9", title: "Breathing" }, offer: { id: "o3" }, progressPct: 12.6 });
  assert.deepStrictEqual(alt.payload, { course_id: "co2", course_name: "Yoga", offer_id: "o3", member_id: "m1", progress_pct: 13, lesson_id: "le9", lesson_name: "Breathing" });
  // progress is clamped; a course event without a percentage is 100
  assert.strictEqual(lessonDone({ progress_pct: 250 }).payload.progress_pct, 100);
  assert.strictEqual(courseDone({ progress_pct: undefined }).payload.progress_pct, 100);
  // an explicit contact id wins; a member without one falls back to the email (resolved by emit)
  assert.strictEqual(lessonDone({ contact_id: "c9" }).contactId, "c9");
  assert.strictEqual(engine.membershipEvent("lesson_completed", { subAccountId: "s1", member: { id: "m2", email: "a@x.com" }, course_id: "co1", lesson_id: "le1" }).contactId, null);

  assert.strictEqual(lessonDone({ course_id: "" }), null, "no course");
  assert.strictEqual(lessonDone({ lesson_id: "" }), null, "lesson event without a lesson");
  assert.strictEqual(engine.membershipEvent("course_completed", { member, course_id: "co1" }), null, "no sub-account");
  // the access events are unchanged
  assert.strictEqual(engine.membershipEvent("granted", { subAccountId: "s1", member, offer: { id: "o1" } }).type, T.MEMBERSHIP_GRANTED);
});

test("lesson completed trigger: any course, a specific course, a specific lesson", () => {
  const ev = lessonDone();
  assert.ok(engine.triggerMatches(trig(T.MEMBERSHIP_LESSON_COMPLETED), ev), "no filter = any course");
  assert.ok(engine.triggerMatches(trig(T.MEMBERSHIP_LESSON_COMPLETED, { course_id: "", lesson_id: "" }), ev), "empty filters = any");
  assert.ok(engine.triggerMatches(trig(T.MEMBERSHIP_LESSON_COMPLETED, { course_id: "co1" }), ev));
  assert.ok(!engine.triggerMatches(trig(T.MEMBERSHIP_LESSON_COMPLETED, { course_id: "co2" }), ev));
  assert.ok(engine.triggerMatches(trig(T.MEMBERSHIP_LESSON_COMPLETED, { course_id: "co1", lesson_id: "le1" }), ev));
  assert.ok(!engine.triggerMatches(trig(T.MEMBERSHIP_LESSON_COMPLETED, { course_id: "co1", lesson_id: "le2" }), ev));
  assert.ok(engine.triggerMatches(trig(T.MEMBERSHIP_LESSON_COMPLETED, { lesson_id: "le1" }), ev), "lesson alone");
  // an import that could not re-link the course never widens to "any course"
  assert.ok(!engine.triggerMatches(trig(T.MEMBERSHIP_LESSON_COMPLETED, { course_id: "missing:course:Yoga" }), ev));
  assert.ok(!engine.triggerMatches(trig(T.MEMBERSHIP_COURSE_COMPLETED), ev), "a course trigger ignores lesson events");
});

test("course completed trigger: any course, a specific course", () => {
  const ev = courseDone();
  assert.ok(engine.triggerMatches(trig(T.MEMBERSHIP_COURSE_COMPLETED), ev));
  assert.ok(engine.triggerMatches(trig(T.MEMBERSHIP_COURSE_COMPLETED, { course_id: "co1" }), ev));
  assert.ok(!engine.triggerMatches(trig(T.MEMBERSHIP_COURSE_COMPLETED, { course_id: "co2" }), ev));
  assert.ok(!engine.triggerMatches(trig(T.MEMBERSHIP_LESSON_COMPLETED), ev), "a lesson trigger ignores course events");
  // findMatchingTrigger picks the matching one of several triggers
  const wf = { triggers: [trig(T.MEMBERSHIP_COURSE_COMPLETED, { course_id: "co2" }), { ...trig(T.MEMBERSHIP_COURSE_COMPLETED, { course_id: "co1" }), id: "t2" }] };
  assert.strictEqual(engine.findMatchingTrigger(wf, ev, {}).id, "t2");
});

// =============================================================================================== emit: event ids

test("emitMembership: a caller-provided eventId is used as is; without one every report gets a new id", async () => {
  const seen = [];
  emit.setSink(async (events, eventId) => { seen.push({ type: events[0].type, eventId, contactId: events[0].contactId }); return []; });
  try {
    await emit.emitMembership("lesson_completed", { subAccountId: "s1", member, course_id: "co1", lesson_id: "le1", progress_pct: 50, eventId: "lesson_m1_le1" });
    await emit.emitMembership("lesson_completed", { subAccountId: "s1", member, course_id: "co1", lesson_id: "le1", progress_pct: 50, eventId: "lesson_m1_le1" });
    await emit.emitMembership("course_completed", { subAccountId: "s1", member, course_id: "co1", eventId: "course/m1:co1" });
    assert.deepStrictEqual(seen.map((s) => [s.type, s.eventId, s.contactId]), [
      [T.MEMBERSHIP_LESSON_COMPLETED, "lesson_m1_le1", "c1"],
      [T.MEMBERSHIP_LESSON_COMPLETED, "lesson_m1_le1", "c1"],
      [T.MEMBERSHIP_COURSE_COMPLETED, "course_m1_co1", "c1"], // made doc-id safe
    ]);

    seen.length = 0;
    await emit.emitMembership("granted", { subAccountId: "s1", member, offer: { id: "o1", name: "Gold" } });
    await new Promise((r) => setTimeout(r, 5));
    await emit.emitMembership("granted", { subAccountId: "s1", member, offer: { id: "o1", name: "Gold" } });
    await emit.emitMembership("lesson_completed", { subAccountId: "s1", member, course_id: "co1", lesson_id: "le1" });
    assert.match(seen[0].eventId, /^membership_access_granted_m1_o1_\d+$/, "old id format kept");
    assert.notStrictEqual(seen[0].eventId, seen[1].eventId);
    assert.match(seen[2].eventId, /^membership_lesson_completed_m1_le1_\d+$/);

    // incomplete reports are dropped before anything runs
    seen.length = 0;
    assert.deepStrictEqual(await emit.emitMembership("lesson_completed", { subAccountId: "s1", member, course_id: "co1", eventId: "x" }), []);
    assert.strictEqual(seen.length, 0);
  } finally {
    emit.setSink(null);
  }
});

test("a retried report with the same eventId enrolls once; the member's contact is used; no contact = dropped", async () => {
  store.clear();
  store.set("SubAccount/s1", { agency_id: "ag1", name: "Sub One", timezone: "UTC" });
  store.set("Users/owner", { email: "owner@x.com", status: "active", agency_id: "ag1", role: "agency_owner" });
  store.set("Contact/c1", { sub_account_id: "s1", first_name: "Jane", email: "jane@x.com", tags: [] });
  store.set("Automation/w1", {
    sub_account_id: "s1", name: "Lesson done", status: "active", owner_uid: "owner", trigger_types: [T.MEMBERSHIP_LESSON_COMPLETED],
    triggers: [{ id: "t", type: T.MEMBERSHIP_LESSON_COMPLETED, config: { course_id: "co1", lesson_id: "" } }],
    steps: [{ id: "a", kind: "action", type: "add_tag", config: { tag: "lesson-done" } }], settings: { allow_reenrollment: true },
  });
  const prev = process.env.FUNCTIONS_EMULATOR;
  process.env.FUNCTIONS_EMULATOR = "true";
  const runs = () => [...store.keys()].filter((k) => k.startsWith("AutomationRun/"));
  const report = (over = {}) => emit.emitMembership("lesson_completed", { subAccountId: "s1", member, course_id: "co1", lesson_id: "le1", progress_pct: 25, eventId: "lp_m1_le1", ...over }, { queue: false });
  try {
    const first = await report();
    assert.strictEqual(first.length, 1);
    assert.strictEqual(runs().length, 1);
    assert.ok(runs()[0].startsWith("AutomationRun/lp_m1_le1_"), runs()[0]);
    assert.deepStrictEqual(store.get("Contact/c1").tags, ["lesson-done"]);

    await report(); // retried callable / duplicate delivery
    assert.strictEqual(runs().length, 1, "same id: not enrolled again");

    await report({ eventId: "lp_m1_le1_again" });
    assert.strictEqual(runs().length, 2, "a new occurrence (new id) enrolls again when re-entry is on");

    await report({ eventId: "other_course", course_id: "co2" });
    assert.strictEqual(runs().length, 2, "course filter applied");

    // member without a contact and an unknown email: nothing to enroll
    await report({ eventId: "nobody", member: { id: "m9", email: "ghost@x.com" } });
    // a contact id from another sub-account is never used
    store.set("Contact/cx", { sub_account_id: "s2", email: "x@x.com" });
    await report({ eventId: "foreign", member: { id: "m8", contact_id: "cx" } });
    assert.strictEqual(runs().length, 2);
  } finally {
    if (prev === undefined) delete process.env.FUNCTIONS_EMULATOR;
    else process.env.FUNCTIONS_EMULATOR = prev;
  }
});
