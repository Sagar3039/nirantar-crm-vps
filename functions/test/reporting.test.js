/**
 * Server-side reporting (functions/src/reporting): roll-ups kept by the triggers, the rebuild, and the reportSummary
 * callable's access rules (sub-account access, agency scope, "only assigned data" staff, Payments permission).
 * Plus the "Contact created" timeline entry the Contact trigger writes (functions/src/lib/contactCreated.js).
 * The figures themselves are checked against the browser's old computation in tests/report-server-parity.test.js.
 * Run: cd functions && node --test test/reporting.test.js
 */
const test = require("node:test");
const assert = require("node:assert");
const path = require("node:path");

// ---------------------------------------------------------------- in-memory Firestore (merge sets, increments, paging)
const INC = Symbol("inc");
const FieldValue = { increment: (n) => ({ [INC]: n }) };
const NAME = "__name__";
const FieldPath = { documentId: () => NAME };
const store = new Map();
const clone = (x) => (x === undefined ? undefined : JSON.parse(JSON.stringify(x)));
const isInc = (v) => v && typeof v === "object" && v[INC] !== undefined;
function merge(cur, data) {
  const out = cur && typeof cur === "object" ? { ...cur } : {};
  for (const [k, v] of Object.entries(data)) {
    if (isInc(v)) out[k] = (Number(out[k]) || 0) + v[INC];
    else if (v && typeof v === "object" && !Array.isArray(v)) out[k] = merge(out[k], v);
    else out[k] = clone(v);
  }
  return out;
}
const plain = (data) => merge({}, data); // sentinels resolved against nothing
function docRef(coll, id) {
  const key = `${coll}/${id}`;
  return {
    id,
    _key: key,
    async get() { return { id, exists: store.has(key), data: () => clone(store.get(key)), ref: docRef(coll, id) }; },
    async set(data, opts = {}) { store.set(key, opts.merge ? merge(store.get(key), data) : plain(data)); },
    async create(data) { if (store.has(key)) { const e = new Error("exists"); e.code = 6; throw e; } store.set(key, plain(data)); },
    async update(data) { if (!store.has(key)) throw new Error(`not found ${key}`); store.set(key, merge(store.get(key), data)); },
    async delete() { store.delete(key); },
  };
}
function query(coll, st = { filters: [], lim: Infinity, after: null, fields: null }) {
  const next = (patch) => query(coll, { ...st, ...patch });
  return {
    where: (f, op, v) => next({ filters: [...st.filters, [f, op, v]] }),
    select: (...fields) => next({ fields }),
    orderBy: () => next({}),
    limit: (n) => next({ lim: n }),
    startAfter: (snap) => next({ after: snap.id }),
    async get() {
      let docs = [];
      for (const [key, data] of store) {
        if (!key.startsWith(`${coll}/`)) continue;
        const id = key.slice(coll.length + 1);
        const ok = st.filters.every(([f, op, v]) => {
          const x = data[f];
          if (op === "==") return x === v;
          if (op === ">=") return x !== undefined && x >= v;
          if (op === "<=") return x !== undefined && x <= v;
          if (op === "array-contains") return Array.isArray(x) && x.includes(v);
          if (op === "in") return v.includes(x);
          throw new Error(`op ${op}`);
        });
        if (ok) docs.push({ id, data: () => clone(data), ref: docRef(coll, id) });
      }
      docs.sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
      if (st.after) docs = docs.filter((d) => d.id > st.after);
      docs = docs.slice(0, st.lim);
      return { docs, empty: !docs.length, size: docs.length };
    },
  };
}
const db = {
  collection: (coll) => ({ doc: (id) => docRef(coll, id), where: (...a) => query(coll).where(...a) }),
  async getAll(...refs) { return Promise.all(refs.map((r) => r.get())); },
  async runTransaction(fn) {
    return fn({ get: (r) => r.get(), set: (r, d, o) => r.set(d, o), update: (r, d) => r.update(d), create: (r, d) => r.create(d) });
  },
  batch() {
    const ops = [];
    // All or nothing, like Firestore: a create() of an existing doc fails the whole batch before anything is written.
    return {
      set: (r, d, o) => ops.push(["set", r, () => r.set(d, o)]),
      create: (r, d) => ops.push(["create", r, () => r.create(d)]),
      async commit() {
        for (const [kind, r] of ops) if (kind === "create" && store.has(r._key)) { const e = new Error("exists"); e.code = 6; throw e; }
        for (const [, , op] of ops) await op();
      },
    };
  },
  bulkWriter() {
    const ops = [];
    return { onWriteError() {}, set: (r, d) => ops.push(() => r.set(d)), delete: (r) => ops.push(() => r.delete()), async close() { for (const op of ops) await op(); } };
  },
};
const put = (coll, id, data) => store.set(`${coll}/${id}`, clone(data));
const get = (coll, id) => clone(store.get(`${coll}/${id}`));
const all = (coll) => [...store.entries()].filter(([k]) => k.startsWith(`${coll}/`)).map(([k, v]) => ({ id: k.slice(coll.length + 1), ...clone(v) }));

function stub(rel, exports_) {
  const abs = require.resolve(path.join(__dirname, "..", rel));
  require.cache[abs] = { id: abs, filename: abs, loaded: true, exports: exports_ };
}
require.cache[require.resolve("firebase-admin/firestore")] = { id: "fs", filename: "fs", loaded: true, exports: { FieldValue, FieldPath } };
stub("src/lib/admin.js", { db, admin: {} });
stub("src/lib/rateLimit.js", { enforceRateLimit: async () => {} });

const R = require("../src/reporting/rollup");
const report = require("../src/reporting/report");
const { buildSummary } = require("../src/reporting/api");
const { logContactCreated, contactCreatedActivity } = require("../src/lib/contactCreated");

const reset = () => store.clear();
const rollups = (acc) => all("ReportRollup").filter((d) => d.sub_account_id === acc && d.grain !== "meta");
const dayDoc = (acc, key) => get("ReportRollup", `${acc}_${key}`);

// ---------------------------------------------------------------- roll-ups by trigger
test("triggers keep roll-ups: a new contact counts on its day and quarter hour, edits move it, a delete removes it", async () => {
  reset();
  const c = { sub_account_id: "S1", agency_id: "A", created_at: "2026-11-21T10:07:00.000Z", status: "lead", source: "Website" };
  assert.equal(await report.applyWrite(db, "Contact", null, c), 2);
  let day = dayDoc("S1", "20261121");
  assert.deepEqual([day.contacts.n, day.contacts.status.lead, day.contacts.source.k_Website, day.contacts.q["1000"], day.agency_id], [1, 1, 1, 1, "A"]);
  assert.equal(get("ReportRollup", "S1_20261121T1000").contacts.n, 1);

  await report.applyWrite(db, "Contact", c, { ...c, status: "customer", source: "Referral" });
  day = dayDoc("S1", "20261121");
  assert.deepEqual([day.contacts.n, day.contacts.status.lead, day.contacts.status.customer, day.contacts.source.k_Website, day.contacts.source.k_Referral], [1, 0, 1, 0, 1]);

  assert.equal(await report.applyWrite(db, "Contact", c, { ...c, phone: "+911234" }), 0, "edits the report doesn't count write nothing");
  await report.applyWrite(db, "Contact", { ...c, status: "customer", source: "Referral" }, null);
  assert.equal(dayDoc("S1", "20261121").contacts.n, 0);

  // A call that finishes, and a message that fails, are counted as they change.
  const call = { sub_account_id: "S1", type: "call", direction: "outbound", status: "ringing", created_date: "2026-11-21T11:00:00.000Z" };
  await report.applyWrite(db, "Activity", null, call);
  await report.applyWrite(db, "Activity", call, { ...call, status: "completed", duration_seconds: 125 });
  assert.deepEqual(dayDoc("S1", "20261121").calls, { n: 1, outbound: 1, completed: 1, seconds: 125, timed: 1 });
  await report.applyWrite(db, "Activity", null, { sub_account_id: "S1", type: "note", created_date: "2026-11-21T11:00:00.000Z" });
  assert.equal(dayDoc("S1", "20261121").messages, undefined, "notes are not report activity");
});

test("rebuild: the first report of an account computes its roll-ups from the records, once; stale docs are removed", async () => {
  reset();
  put("Contact", "c1", { sub_account_id: "S1", created_at: "2026-11-20T09:00:00.000Z", source: "Website", status: "lead" });
  put("Contact", "c2", { sub_account_id: "S1", created_date: "2026-11-21T23:50:00.000Z" });
  put("Contact", "c3", { sub_account_id: "S2", created_at: "2026-11-21T09:00:00.000Z" });
  put("Activity", "a1", { sub_account_id: "S1", type: "sms", direction: "inbound", created_date: "2026-11-20T09:30:00.000Z" });
  put("Activity", "a2", { sub_account_id: "S1", type: "task", created_date: "2026-11-20T09:30:00.000Z" });
  put("Appointment", "p1", { sub_account_id: "S1", status: "no_show", booking_calendar_id: "cal1", start_time: "2026-11-22T05:00:00.000Z" });
  put("ReportRollup", "S1_20200101", { sub_account_id: "S1", grain: "day", key: "20200101", contacts: { n: 99 } }); // left from an old build
  assert.equal(await report.ensureRollups(db, "S1"), "rebuilt");
  assert.equal(await report.ensureRollups(db, "S1"), "ready");
  assert.equal(get("ReportRollup", "S1_20200101"), undefined);
  assert.equal(dayDoc("S1", "20261120").contacts.n, 1);
  assert.equal(dayDoc("S1", "20261120").messages.sms.inbound, 1);
  assert.equal(dayDoc("S1", "20261121").contacts.n, 1);
  assert.equal(get("ReportRollup", "S1_meta").version, R.ROLLUP_VERSION);
  assert.deepEqual(get("ReportRollup", "S1_meta").records, { contacts: 2, activities: 1, appointments: 1 });
  assert.ok(!rollups("S1").some((d) => d.contacts?.n === 99));
  assert.equal(rollups("S2").length, 0, "another account is not touched");
  assert.equal(await report.ensureRollups(db, "S2", { build: false }), "stale");
});

// ---------------------------------------------------------------- reportSummary access
function seedTenants() {
  reset();
  put("SubAccount", "S1", { name: "Alpha", agency_id: "A", business_currency: "INR" });
  put("SubAccount", "S2", { name: "Beta", agency_id: "A", business_currency: "INR" });
  put("SubAccount", "S3", { name: "Other agency", agency_id: "B" });
  put("Users", "owner", { status: "active", role: "agency_owner", agency_id: "A" });
  put("Users", "staff", { status: "active", role: "staff", agency_id: "A", assigned_subaccounts: ["S1"] });
  put("Users", "mine", { status: "active", role: "staff", agency_id: "A", assigned_subaccounts: ["S1"], restrict_assigned_data: true, subaccount_access: { S1: { role: "staff", permissions: { payments: { enabled: false } } } } });
  put("Contact", "c1", { sub_account_id: "S1", created_at: "2026-11-20T09:00:00.000Z", source: "Website", status: "customer" });
  put("Contact", "c2", { sub_account_id: "S2", created_at: "2026-11-20T10:00:00.000Z", source: "Referral" });
  put("Deal", "d1", { sub_account_id: "S1", status: "won", value: 500, owner_id: "mine", created_at: "2026-11-10T00:00:00.000Z", won_at: "2026-11-20T00:00:00.000Z" });
  put("Deal", "d2", { sub_account_id: "S1", status: "won", value: 900, owner_id: "someone", created_at: "2026-11-10T00:00:00.000Z", won_at: "2026-11-20T00:00:00.000Z" });
  put("Deal", "d3", { sub_account_id: "S2", status: "open", value: 50, created_at: "2026-11-20T00:00:00.000Z" });
  put("PayTransaction", "t1", { account_id: "S1", status: "succeeded", amount_cents: 12345, mode: "manual", created_at: "2026-11-20T00:00:00.000Z" });
}
const call = (uid, data) => buildSummary({ auth: { uid, token: {} }, data }, { db });
const NOV = { from: Date.UTC(2026, 10, 1), to: Date.UTC(2026, 10, 30, 23, 59, 59, 999) };

test("reportSummary: a sub-account report needs access to it; figures come from roll-ups and the person's own view", async () => {
  seedTenants();
  const own = await call("staff", { scope: "account", accountId: "S1", range: NOV, tz: "Asia/Kolkata" });
  assert.equal(own.overview.contacts, 1);
  assert.equal(own.attribution.customers, 1);
  assert.equal(own.overview.wonRevenue, 1400);
  assert.equal(own.sales.collectedCents, 12345);
  assert.equal(own.paymentsAvailable, true);
  assert.equal(own.currency, "INR");
  assert.equal(own.timezone, "Asia/Kolkata");
  await assert.rejects(call("staff", { scope: "account", accountId: "S2", range: NOV }), (e) => e.code === "permission-denied");
  await assert.rejects(call("nobody", { scope: "account", accountId: "S1", range: NOV }), (e) => e.code === "permission-denied");
  await assert.rejects(call("staff", { scope: "account", accountId: "S1", range: { from: 5, to: 1 } }), (e) => e.code === "invalid-argument");

  // "Only assigned data" + Payments switched off: their own opportunities only, and no payment figures.
  const limited = await call("mine", { scope: "account", accountId: "S1", range: NOV, tz: "UTC" });
  assert.equal(limited.overview.wonRevenue, 500);
  assert.equal(limited.paymentsAvailable, false);
  assert.equal(limited.sales.collectedCents, 0);
});

test("reportSummary: the agency report covers only reachable sub-accounts, with the per-sub-account table on request", async () => {
  seedTenants();
  const agency = await call("owner", { scope: "agency", accountIds: ["S1", "S2"], perAccount: true, range: NOV, tz: "UTC" });
  assert.equal(agency.overview.contacts, 2);
  assert.equal(agency.paymentsAvailable, false, "payments only for one chosen sub-account");
  assert.equal(agency.transactionsHint, "Choose one sub-account");
  assert.deepEqual(agency.perAccount.map((r) => [r.name, r.contacts, r.won]), [["Alpha", 1, 1400], ["Beta", 1, 0]]);
  const one = await call("owner", { scope: "agency", accountIds: ["S2"], range: NOV });
  assert.deepEqual(one.perAccount, []);
  assert.equal(one.overview.opportunities, 1);
  await assert.rejects(call("owner", { scope: "agency", accountIds: ["S1", "S3"], range: NOV }), (e) => e.code === "permission-denied");
  await assert.rejects(call("staff", { scope: "agency", accountIds: ["S1", "S2"], range: NOV }), (e) => e.code === "permission-denied");
});

// ---------------------------------------------------------------- "Contact created"
test("contact created: one timeline entry per new contact, whatever made it, never twice", async () => {
  reset();
  const manual = { sub_account_id: "S1", agency_id: "A", first_name: "Asha", last_name: "Rao", created_source: "manual", created_by_name: "Sam", created_by_id: "u1", created_date: "2026-11-21T08:00:00.000Z" };
  assert.equal(await logContactCreated(db, "c1", null, manual), true);
  assert.equal(await logContactCreated(db, "c1", null, manual), false, "a repeated trigger delivery adds nothing");
  assert.equal(await logContactCreated(db, "c1", manual, { ...manual, first_name: "A" }), false, "updates are not creations");
  const a = get("Activity", "contact_created_c1");
  assert.deepEqual([a.type, a.title, a.description, a.contact_id, a.contact_name, a.created_date, a.created_by], ["contact", "Contact created", "Added by Sam", "c1", "Asha Rao", "2026-11-21T08:00:00.000Z", "u1"]);
  const how = (c) => contactCreatedActivity("x", { sub_account_id: "S1", ...c }).description;
  assert.equal(how({ created_source: "import" }), "Imported from a file");
  assert.equal(how({ created_source: "form", source: "Form: Contact us" }), 'From the form "Contact us"');
  assert.equal(how({ source: "Booking page" }), "From a booking");
  assert.equal(how({ created_via: "api", source: "API" }), "Added through the API");
  assert.equal(how({ created_source: "manual", created_by_name: "CRM UI", source: "Referral" }), "Added by hand · Source: Referral");
  assert.equal(how({ source: "Facebook Messenger" }), "Source: Facebook Messenger");
});

test("the Contact trigger writes the entry and the roll-ups, alongside the workflows", async () => {
  reset();
  stub("src/mailbox.js", { MAILBOX_SECRETS: [], resolveSendingMailbox: async () => null, sendFromMailbox: async () => ({}) });
  stub("src/automation/runner.js", { processEvents: async () => [], runTest: async () => [], resumeDueRuns: async () => ({}), manualEnroll: async () => null });
  stub("src/automation/staffNotify.js", { notifyStaff: async () => [] });
  stub("src/automation/opportunityJobs.js", { syncContactToDeals: async () => 0, sweepStaleOpportunities: async () => ({}) });
  const { writeHandlers } = require("../src/automation/triggers");
  const snap = (data) => ({ exists: Boolean(data), data: () => data });
  const contact = { sub_account_id: "S1", first_name: "Jane", created_source: "form", source: "Form: Demo", created_date: "2026-11-21T08:10:00.000Z" };
  await writeHandlers.Contact({ id: "e1", document: "Contact/c9", params: { docId: "c9" }, data: { before: snap(null), after: snap(contact) } });
  await writeHandlers.Contact({ id: "e1", document: "Contact/c9", params: { docId: "c9" }, data: { before: snap(null), after: snap(contact) } }); // redelivered
  assert.equal(all("Activity").length, 1);
  assert.equal(get("Activity", "contact_created_c9").description, 'From the form "Demo"');
  assert.equal(dayDoc("S1", "20261121").contacts.n, 1, "a redelivered event is counted once");
  assert.ok(get("ReportRollup", "S1_evt_e1"), "the event marker (removed by the TTL policy)");
  // A different event for the same contact (an edit) still counts.
  await writeHandlers.Contact({ id: "e2", document: "Contact/c9", params: { docId: "c9" }, data: { before: snap(contact), after: snap({ ...contact, status: "customer" }) } });
  assert.equal(dayDoc("S1", "20261121").contacts.status.customer, 1);
});
