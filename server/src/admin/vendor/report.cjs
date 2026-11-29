/**
 * Reporting figures for the sub-account Reporting page and the agency Reports page, computed on the server.
 *
 *   assembleReport(...)   pure: roll-up sums + opportunities / campaigns / payments -> every tab's figures
 *   accountRow(...)       pure: one sub-account's line in the agency "By Sub-account" table
 *   loadAccount(...)      Firestore: one sub-account's inputs for a range (roll-ups, deals, campaigns, ...)
 *   ensureRollups(...)    Firestore: rebuilds a sub-account's roll-ups when they are missing or out of date
 *   rebuildRollups(...)   Firestore: recomputes them from the records (also functions/scripts/reportRollupBackfill.js)
 *   applyWrite(...)       Firestore: keeps them current on every Contact / Activity / Appointment write (triggers)
 *
 * Contacts, calls / messages and appointments come from the roll-ups (reporting/rollup.js), so a report reads a few
 * dozen small documents however many records an account has. Opportunities, campaigns and payments are still read
 * (only the fields the figures use): their totals depend on who is asking (staff limited to their own opportunities,
 * Payments permission) and on dates that change after the record is made (won / lost).
 */
const M = require("./reportMath.cjs");
const R = require("./reportRollup.cjs");

const STATUS_ORDER = ["lead", "prospect", "customer", "churned", "unqualified"];
const nameMap = (rows) => Object.fromEntries((rows || []).map((r) => [r.id, r.name || r.title || "Untitled"]));
const nonNeg = (n) => Math.max(0, M.num(n));

/** { from: Date|null, to: Date|null } from { from: ms|null, to: ms|null }. */
const dateRange = (r) => ({ from: r?.from === null || r?.from === undefined ? null : new Date(r.from), to: r?.to === null || r?.to === undefined ? null : new Date(r.to) });

/** Appointments by calendar from the roll-up keys ([calendarId, calendar_name] JSON), named like the page did. */
function appointmentFigures(sums, calendarNames = {}) {
  const totals = { booked: 0, showed: 0, noShow: 0, cancelled: 0, upcoming: 0 };
  const per = new Map();
  for (const [key, row] of Object.entries(sums.appointments || {})) {
    let calId = "";
    let calName = "";
    try {
      [calId, calName] = JSON.parse(R.dec(key));
    } catch {
      /* an unreadable key still counts, under "Calendar" */
    }
    const name = calendarNames[calId] || calName || (calId ? "Calendar" : "No calendar");
    if (!per.has(name)) per.set(name, { name, booked: 0, showed: 0, noShow: 0, cancelled: 0, upcoming: 0 });
    const r = per.get(name);
    r.booked += M.num(row.n);
    for (const k of ["showed", "noShow", "cancelled", "upcoming"]) r[k] += M.num(row[k]);
  }
  for (const r of per.values()) {
    for (const k of Object.keys(totals)) totals[k] += r[k];
  }
  for (const k of Object.keys(totals)) totals[k] = nonNeg(totals[k]);
  const decided = totals.showed + totals.noShow;
  const byCalendar = [...per.values()].filter((r) => r.booked > 0).sort((x, y) => y.booked - x.booked || x.name.localeCompare(y.name));
  return { ...totals, showRate: decided ? Math.round((totals.showed / decided) * 1000) / 10 : 0, byCalendar };
}

function callFigures(sums) {
  const c = sums.calls;
  return {
    total: nonNeg(c.n), inbound: nonNeg(c.inbound), outbound: nonNeg(c.outbound), missed: nonNeg(c.missed), completed: nonNeg(c.completed),
    totalSeconds: nonNeg(c.seconds), avgSeconds: c.timed > 0 ? Math.round(nonNeg(c.seconds) / c.timed) : 0,
  };
}

function messagingFigures(sums) {
  const out = {};
  for (const ch of R.MESSAGE_TYPES) {
    const m = sums.messages[ch];
    out[ch] = { outbound: nonNeg(m.outbound), inbound: nonNeg(m.inbound), failed: nonNeg(m.failed) };
  }
  return out;
}

/**
 * Every tab's figures. Same rules as the browser's ReportBody (src/components/marketing/reporting/ReportViews.jsx)
 * used to apply to raw records:
 *   sums          roll-up sums for the range (rollup.addDocs / mergeSums)
 *   deals         every opportunity the person may see (won / lost are counted by close date, not created date)
 *   campaigns     Campaign docs; transactions: PayTransaction docs, or null when the person can't see payments
 *   range         { from: ms|null, to: ms|null }; tz: the viewer's time zone (month buckets)
 */
function assembleReport({ sums, deals = [], campaigns = [], pipelines = [], calendars = [], transactions = null, range, tz = "UTC" }) {
  const r = dateRange(range);
  const bounded = r.from && r.to ? r : null;
  const calendarNames = nameMap(calendars);
  const pipelineNames = nameMap(pipelines);
  const createdDeals = M.filterByRange(deals, r);
  const msgCampaigns = M.filterByRange((campaigns || []).filter(M.isMessageCampaign), r, M.CAMPAIGN_DATE_FIELDS);
  const txInRange = M.filterByRange(transactions, r, M.TRANSACTION_DATE_FIELDS);
  const camp = M.campaignReport(msgCampaigns);
  const c = sums.contacts;

  const contactKeys = bounded ? M.monthsBetween(r.from, r.to, tz) : Object.keys(sums.months).filter((k) => sums.months[k] > 0).sort();
  const contactMonths = contactKeys.map((k) => ({ key: k, month: M.monthLabel(k), contacts: nonNeg(sums.months[k]) }));
  const dealMonths = M.salesByMonth(deals, r, tz);
  const monthKeys = bounded ? contactKeys : [...new Set([...contactKeys, ...dealMonths.map((m) => m.key)])].sort();
  const monthly = monthKeys.map((k) => {
    const cm = contactMonths.find((m) => m.key === k);
    const dm = dealMonths.find((m) => m.key === k);
    return { key: k, month: cm?.month || dm?.month || k, contacts: cm?.contacts || 0, won: dm?.won || 0, created: dm?.created || 0 };
  });

  return {
    overview: {
      contacts: nonNeg(c.n),
      opportunities: createdDeals.length,
      wonRevenue: M.wonValueInRange(deals, r),
      monthly,
      statusData: STATUS_ORDER.map((s) => ({ name: s, value: nonNeg(c.status[s]) })).filter((d) => d.value > 0),
      campaignRows: camp.rows,
    },
    attribution: {
      total: nonNeg(c.n),
      bySource: M.countList(c.source),
      firstTouch: M.countList(c.first),
      lastTouch: M.countList(c.last),
      byCampaign: M.countList(c.campaign),
      customers: nonNeg(c.status.customer),
    },
    appointments: appointmentFigures(sums, calendarNames),
    calls: callFigures(sums),
    messaging: { channels: messagingFigures(sums), campaigns: camp },
    sales: M.salesReport(deals, txInRange, pipelineNames, { range: r, pipelines }),
    paymentsAvailable: Array.isArray(transactions),
  };
}

/** One sub-account's line of the agency "By Sub-account" table (Reports.jsx used to compute it in the browser). */
function accountRow({ id, subAccount, sums, deals = [], campaigns = [], range }) {
  const r = dateRange(range);
  const camps = M.filterByRange((campaigns || []).filter(M.isMessageCampaign), r, M.CAMPAIGN_DATE_FIELDS);
  return {
    id,
    name: subAccount?.name || "Untitled",
    contacts: nonNeg(sums.contacts.n),
    opportunities: M.filterByRange(deals, r).length,
    currency: M.currencyOf(subAccount),
    won: M.wonValueInRange(deals, r),
    appointments: nonNeg(Object.values(sums.appointments).reduce((t, row) => t + M.num(row.n), 0)),
    calls: nonNeg(sums.calls.n),
    campaignSent: M.campaignReport(camps).totals.sent,
  };
}

/* -------------------------------------------------------------- Firestore -------------------------------------------------------------- */

const DEAL_FIELDS = [
  "status", "value", "created_at", "created_date", "createdAt", "date_added", "won_at", "lost_at", "last_status_change", "closed_at",
  "updated_at", "updated_date", "pipeline_id", "stage_id", "stage", "lost_reason", "source", "owner_id", "owner_name",
];
const CAMPAIGN_FIELDS = [
  "type", "name", "status", "sent_count", "sent", "delivered_count", "delivered", "open_count", "opened", "click_count", "clicked",
  "bounce_count", "bounced", "unsubscribe_count", "unsubscribed", "spam_count", "spam_reports", "failed_count", ...M.CAMPAIGN_DATE_FIELDS,
];
const CONTACT_FIELDS = ["sub_account_id", "agency_id", ...M.CREATED_FIELDS, "status", "source", "attribution", "first_touch", "last_touch", "utm", "utm_source", "utm_medium", "utm_campaign"];
const ACTIVITY_FIELDS = ["sub_account_id", "agency_id", "type", "direction", "status", "duration_seconds", ...M.ACTIVITY_DATE_FIELDS];
const APPOINTMENT_FIELDS = ["sub_account_id", "agency_id", "status", "booking_calendar_id", "calendar_id", "calendar_name", ...M.APPOINTMENT_DATE_FIELDS];

const docsOf = (snap) => snap.docs.map((d) => ({ id: d.id, ...d.data() }));

/** The roll-up docs a range needs (rollup.planRange), read in parallel. */
async function loadRollups(db, accountId, range) {
  const plan = R.planRange(range);
  const base = db.collection(R.COLLECTION).where("sub_account_id", "==", accountId);
  const reads = [];
  if (plan.allTime) {
    reads.push(base.where("grain", "==", "day").get());
  } else {
    if (plan.days) {
      let q = base.where("grain", "==", "day").where("key", ">=", plan.days[0]);
      if (plan.days[1] !== null) q = q.where("key", "<=", plan.days[1]);
      if (plan.days[1] === null || plan.days[0] <= plan.days[1]) reads.push(q.get());
    }
    for (const [a, b] of plan.slots) reads.push(base.where("grain", "==", "slot").where("key", ">=", a).where("key", "<=", b).get());
  }
  const snaps = await Promise.all(reads);
  return snaps.flatMap((s) => s.docs.map((d) => d.data()));
}

/** Opportunities this person may see: everything, or (staff limited to "only assigned data") their own / followed ones. */
async function loadDeals(db, accountId, { restrictedTo = null } = {}) {
  const base = db.collection("Deal").where("sub_account_id", "==", accountId);
  if (!restrictedTo) return docsOf(await base.select(...DEAL_FIELDS).get());
  const [own, followed] = await Promise.all([
    base.where("owner_id", "==", restrictedTo).select(...DEAL_FIELDS).get(),
    base.where("follower_ids", "array-contains", restrictedTo).select(...DEAL_FIELDS).get(),
  ]);
  const merged = new Map();
  for (const d of [...own.docs, ...followed.docs]) merged.set(d.id, { id: d.id, ...d.data() });
  return [...merged.values()];
}

/** Payments of a sub-account in the range (PayTransaction is keyed by account_id). */
async function loadTransactions(db, accountId, range) {
  const base = db.collection("PayTransaction").where("account_id", "==", accountId);
  const fields = ["status", "mode", "livemode", "amount_cents", "refunded_cents", "created_at"];
  let q = base;
  if (range.from !== null) q = q.where("created_at", ">=", new Date(range.from).toISOString());
  if (range.to !== null) q = q.where("created_at", "<=", new Date(range.to).toISOString());
  try {
    return docsOf(await q.select(...fields).get());
  } catch (err) {
    if (q === base) throw err;
    // The (account_id, created_at) index is still building: read them all (assembleReport filters by date anyway).
    console.warn("[reporting] payments range query unavailable, reading all:", err?.message);
    return docsOf(await base.select(...fields).get());
  }
}

/**
 * One sub-account's inputs for a range. `access` = { restrictedTo: uid|null, payments: boolean }.
 * Returns { sums, deals, campaigns, pipelines, calendars, transactions (null = not allowed / not asked / failed),
 * failed: names of the parts that could not be read } - one failed read never hides the others.
 */
async function loadAccount(db, accountId, { range, tz, access = {}, wantPayments = true }) {
  const failed = [];
  const part = (name, promise, fallback) => promise.catch((err) => {
    console.error(`[reporting] ${name} of ${accountId} could not be read:`, err?.message || err);
    failed.push(name);
    return fallback;
  });
  const [rollups, deals, campaigns, pipelines, calendars, transactions] = await Promise.all([
    part("rollups", loadRollups(db, accountId, range), []),
    part("deals", loadDeals(db, accountId, { restrictedTo: access.restrictedTo || null }), []),
    part("campaigns", db.collection("Campaign").where("sub_account_id", "==", accountId).select(...CAMPAIGN_FIELDS).get().then(docsOf), []),
    part("pipelines", db.collection("Pipeline").where("sub_account_id", "==", accountId).select("name", "title", "stages", "is_default", "deleted_at").get().then(docsOf), []),
    part("calendars", db.collection("BookingCalendar").where("sub_account_id", "==", accountId).select("name", "title").get().then(docsOf), []),
    access.payments && wantPayments ? part("payments", loadTransactions(db, accountId, range), null) : Promise.resolve(null),
  ]);
  return { sums: R.addDocs(R.emptySums(), rollups, tz), deals, campaigns, pipelines, calendars, transactions, failed };
}

/* --------------------------------------------------------------- roll-ups --------------------------------------------------------------- */

/** Reads a query page by page (1,000 at a time), calling onDoc(data) for each document. */
async function scan(query, onDoc) {
  const { FieldPath } = require("firebase-admin/firestore");
  let last = null;
  let count = 0;
  for (;;) {
    let q = query.orderBy(FieldPath.documentId()).limit(1000);
    if (last) q = q.startAfter(last);
    const snap = await q.get();
    for (const d of snap.docs) onDoc(d.data());
    count += snap.size;
    if (snap.size < 1000) return count;
    last = snap.docs[snap.docs.length - 1];
  }
}

/**
 * Recomputes a sub-account's roll-ups from its contacts, calls / messages and appointments, replacing what was there.
 * A record written while this runs may be counted twice or missed until the next rebuild (a few seconds' window).
 */
async function rebuildRollups(db, accountId, { now = () => new Date() } = {}) {
  const delta = new Map();
  const add = (kind) => (rec) => R.addContribution(delta, R.contribution(kind, rec), +1);
  const records = { contacts: 0, activities: 0, appointments: 0 };
  records.contacts = await scan(db.collection("Contact").where("sub_account_id", "==", accountId).select(...CONTACT_FIELDS), add("Contact"));
  for (const type of R.ACTIVITY_TYPES) {
    records.activities += await scan(db.collection("Activity").where("sub_account_id", "==", accountId).where("type", "==", type).select(...ACTIVITY_FIELDS), add("Activity"));
  }
  records.appointments = await scan(db.collection("Appointment").where("sub_account_id", "==", accountId).select(...APPOINTMENT_FIELDS), add("Appointment"));
  const docs = R.applyDelta(new Map(), delta);

  const coll = db.collection(R.COLLECTION);
  const at = now().toISOString();
  const existing = await coll.where("sub_account_id", "==", accountId).select().get();
  const writer = db.bulkWriter();
  writer.onWriteError((err) => err.failedAttempts < 5);
  // Event markers stay (applyWrite): an event redelivered after the rebuild must still count once.
  for (const d of existing.docs) if (!docs.has(d.id) && d.id !== R.metaId(accountId) && !d.id.startsWith(`${accountId}_evt_`)) writer.delete(d.ref);
  for (const [id, doc] of docs) {
    const { agency_id: agencyId, ...rest } = doc;
    writer.set(coll.doc(id), { ...rest, ...(agencyId ? { agency_id: agencyId } : {}), updated_at: at });
  }
  await writer.close();
  await coll.doc(R.metaId(accountId)).set({ sub_account_id: accountId, grain: "meta", key: "meta", version: R.ROLLUP_VERSION, built_at: at, building_until: null, docs: docs.size, records });
  return { docs: docs.size, records };
}

const BUILD_CLAIM_MS = 10 * 60 * 1000;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/**
 * Makes sure a sub-account's roll-ups exist and are current (ROLLUP_VERSION). The first report after this feature
 * ships (or after a version bump) rebuilds them; a second viewer meanwhile waits for that build instead of running
 * another one. Returns "ready" | "rebuilt" | "busy" (someone else is still building after `waitMs`) | "stale" (not
 * current and `build: false`).
 */
async function ensureRollups(db, accountId, { waitMs = 60000, build = true } = {}) {
  const ref = db.collection(R.COLLECTION).doc(R.metaId(accountId));
  const current = (meta) => Boolean(meta && meta.version === R.ROLLUP_VERSION && !meta.building_until);
  const first = await ref.get();
  if (current(first.exists ? first.data() : null)) return "ready";
  if (!build) return "stale";
  const deadline = Date.now() + waitMs;
  for (;;) {
    const claim = await db.runTransaction(async (tx) => {
      const snap = await tx.get(ref);
      const meta = snap.exists ? snap.data() : null;
      if (current(meta)) return "ready";
      if (meta?.building_until && Date.parse(meta.building_until) > Date.now()) return "wait";
      tx.set(ref, { sub_account_id: accountId, grain: "meta", key: "meta", building_until: new Date(Date.now() + BUILD_CLAIM_MS).toISOString() }, { merge: true });
      return "build";
    });
    if (claim === "ready") return "ready";
    if (claim === "build") {
      try {
        await rebuildRollups(db, accountId);
      } catch (err) {
        await ref.set({ building_until: null }, { merge: true }).catch(() => null);
        throw err;
      }
      return "rebuilt";
    }
    if (Date.now() > deadline) return "busy";
    await sleep(2000);
  }
}

const RETRYABLE = new Set([4, 8, 10, 14, "deadline-exceeded", "resource-exhausted", "aborted", "unavailable"]);

const ALREADY_EXISTS = new Set([6, "already-exists"]);
const EVENT_MARKER_MS = 3 * 86400000;

/**
 * Applies one Contact / Activity / Appointment write to the roll-ups ("remove what the old version counted, add what
 * the new one counts"). Called by the existing Firestore triggers (automation/triggers.js). Returns the docs touched.
 * `eventId` (the trigger event's id) makes it count once: a marker doc ({acc}_evt_<id>, grain "event", removed by the
 * expires_at TTL policy after 3 days) is created in the same batch, so a redelivered event - or a retry after a commit
 * that did go through - fails on the marker and changes nothing.
 * Busy days (an import of thousands of contacts) contend on one document, so contention is retried a few times.
 */
async function applyWrite(db, kind, before, after, { attempts = 5, eventId = null } = {}) {
  const delta = R.deltaForWrite(kind, before, after);
  if (!delta.size) return 0;
  const { FieldValue } = require("firebase-admin/firestore");
  const coll = db.collection(R.COLLECTION);
  const markerAccount = [...delta.values()][0].meta.sub_account_id;
  const marker = eventId ? `${markerAccount}_evt_${String(eventId).replace(/[^A-Za-z0-9_-]/g, "_").slice(0, 200)}` : null;
  for (let attempt = 1; ; attempt++) {
    const batch = db.batch();
    const at = new Date().toISOString();
    if (marker) batch.create(coll.doc(marker), { sub_account_id: markerAccount, grain: "event", key: String(eventId).slice(0, 200), kind, created_at: at, expires_at: new Date(Date.now() + EVENT_MARKER_MS) });
    for (const [id, d] of delta) {
      const { agency_id: agencyId, ...meta } = d.meta;
      batch.set(coll.doc(id), { ...meta, ...(agencyId ? { agency_id: agencyId } : {}), ...R.nestedValues(d.values, (v) => FieldValue.increment(v)), updated_at: at }, { merge: true });
    }
    try {
      await batch.commit();
      return delta.size;
    } catch (err) {
      if (marker && ALREADY_EXISTS.has(err?.code)) return 0; // this event was counted already
      if (attempt >= attempts || !RETRYABLE.has(err?.code)) throw err;
      await sleep(150 * 2 ** attempt + Math.floor(Math.random() * 150));
    }
  }
}

module.exports = {
  assembleReport, accountRow, appointmentFigures, dateRange,
  loadRollups, loadDeals, loadTransactions, loadAccount, rebuildRollups, ensureRollups, applyWrite, scan,
  CONTACT_FIELDS, ACTIVITY_FIELDS, APPOINTMENT_FIELDS, DEAL_FIELDS, CAMPAIGN_FIELDS,
};
