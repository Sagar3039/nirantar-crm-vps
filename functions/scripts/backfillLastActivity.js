#!/usr/bin/env node
/**
 * Fills Contact.last_activity_at / last_activity_type (functions/src/lib/lastActivity.js) from the history that existed
 * before the server kept them. NOT a deployed function. Run once after the release that adds the triggers is deployed
 * (from then on the triggers keep every new activity). Safe to re-run: it only ever moves a contact's time forward,
 * in a transaction per contact, so it can run while the app is live and never undoes what a trigger wrote meanwhile.
 *
 *   cd functions
 *   gcloud auth application-default login
 *   GOOGLE_CLOUD_PROJECT=nirantarcrm node scripts/backfillLastActivity.js                       # dry run, every sub-account
 *   GOOGLE_CLOUD_PROJECT=nirantarcrm node scripts/backfillLastActivity.js --account=<id>        # dry run, one sub-account
 *   GOOGLE_CLOUD_PROJECT=nirantarcrm node scripts/backfillLastActivity.js --apply               # write, every sub-account
 *   GOOGLE_CLOUD_PROJECT=nirantarcrm node scripts/backfillLastActivity.js --apply --account=<id>
 *   options: --page=<n> (documents per read, default 500), --verbose (one line per contact changed)
 *
 * Per sub-account, page by page (only the fields needed): its contacts, then its Activity (messages, calls, notes,
 * tasks, bookings, forms, lead ads, deals, files - the same rules as the trigger: lib/lastActivity.classifyActivity),
 * Appointments (booked / rescheduled / cancelled; not calendar-sync copies), Deals (created / stage / status / won /
 * lost; not imports or migrations), payments (PayTransaction succeeded, PayInvoice paid; not test mode) and e-sign
 * Documents (sent / viewed / signed / declined / completed). Contacts' legacy fields count too (`last_activity` from
 * forms / chat / lead ads / CSV imports; `last_contacted` unless it is just the creation stamp). Each contact gets the
 * newest of all of these when that is newer than what it holds. Records dated in the future are ignored.
 */
const LA = require("../src/lib/lastActivity");

const DEFAULT_PAGE = 500;

const ACTIVITY_FIELDS = [
  "type", "direction", "status", "contact_id", "sub_account_id", "created_date", "created_at", "timestamp", "title",
  "automated", "automation_id", "system", "sender_name", "owner_name", "completed", "completed_at", "updated_date", "updated_at",
];
const CONTACT_FIELDS = ["sub_account_id", "last_activity_at", "last_activity_type", "last_activity", "last_contacted", "created_date", "created_at", "createdAt", "created_source"];
const APPOINTMENT_FIELDS = ["contact_id", "sub_account_id", "created_at", "created_date", "rescheduled_at", "cancelled_at", "external_provider"];
const DEAL_FIELDS = [
  "contact_id", "sub_account_id", "created_at", "created_date", "last_stage_change", "last_status_change", "won_at", "lost_at",
  "created_source", "import_batch_id", "migrated_from", "automation_meta",
];
const PAYMENT_FIELDS = ["contact_id", "account_id", "sub_account_id", "status", "paid_at", "updated_at", "created_at", "mode", "livemode", "paid_test_mode"];
const DOCUMENT_FIELDS = ["contact_id", "sub_account_id", "blocks", "recipients", "sent_at", "completed_at", "declined_at"];

const docIdField = () => require("firebase-admin/firestore").FieldPath.documentId();
const withSelect = (q, fields) => (typeof q.select === "function" ? q.select(...fields) : q);

/** Reads a query page by page (ordered by document id), calling onDoc(id, data) for each document. Returns the count. */
async function scan(query, onDoc, { pageSize = DEFAULT_PAGE, idField = docIdField } = {}) {
  let last = null;
  let count = 0;
  for (;;) {
    let q = query.orderBy(typeof idField === "function" ? idField() : idField).limit(pageSize);
    if (last) q = q.startAfter(last);
    const snap = await q.get();
    for (const d of snap.docs) onDoc(d.id, d.data());
    count += snap.docs.length;
    if (snap.docs.length < pageSize) return count;
    last = snap.docs[snap.docs.length - 1];
  }
}

/** Keeps, per contact, the newest { at, type } offered. Times in the future (past the skew) or undated are dropped. */
function makeTally(now = Date.now()) {
  const best = new Map();
  const offer = (contactId, at, type) => {
    const t = LA.toMs(at);
    if (!contactId || t === null || t > now + LA.FUTURE_SKEW_MS) return;
    const cur = best.get(contactId);
    if (!cur || t > cur.at) best.set(contactId, { at: t, type: type || null });
  };
  return { best, offer };
}

/** Legacy `last_activity` came from forms, website chat and lead ads: say which when the contact's origin tells. */
function legacyType(c) {
  const src = String(c?.created_source || "");
  if (src === "form") return "form";
  if (src === "live_chat") return "chat_inbound";
  if (src === "facebook_lead_ads") return "lead_ad";
  return null;
}

/** Candidates from one Activity document (the trigger's rules, plus a task's completion). */
function offerActivity(offer, a) {
  const c = LA.classifyActivity(a);
  if (c) offer(a.contact_id, c.at, c.type);
  const done = a.type === "task" && (a.status === "completed" || a.completed === true);
  if (done && !(a.automated || a.automation_id || a.system === true)) offer(a.contact_id, a.completed_at || null, "task");
}

function offerAppointment(offer, ap) {
  if (!ap.external_provider) offer(ap.contact_id, ap.created_at || ap.created_date, "appointment");
  offer(ap.contact_id, ap.rescheduled_at, "appointment");
  offer(ap.contact_id, ap.cancelled_at, "appointment");
}

function offerDeal(offer, d) {
  const created = d.created_at || d.created_date || null;
  const createdCounts = !(d.migrated_from === "Opportunity" || d.created_source === "import" || d.import_batch_id || d.automation_meta?.last_run_id);
  if (createdCounts) offer(d.contact_id, created, "opportunity");
  for (const f of ["last_stage_change", "last_status_change", "won_at", "lost_at"]) {
    // An import / migration stamps its own time on these when it creates the deal: that is not activity either.
    if (!createdCounts && created && String(d[f] || "") === String(created)) continue;
    offer(d.contact_id, d[f], "opportunity");
  }
}

function offerPayment(offer, p, { invoice = false } = {}) {
  const { isTestPayment } = require("../src/billing/testMode");
  if (isTestPayment(p)) return;
  if (invoice ? p.status !== "paid" : p.status !== "succeeded" && p.status !== "refunded" && p.status !== "partially_refunded") return;
  offer(p.contact_id, p.paid_at || (invoice ? p.updated_at : p.created_at) || p.created_at, "payment");
}

function offerDocument(offer, doc) {
  if (!Array.isArray(doc.blocks)) return; // a contact file, not an e-sign document (those log a "document" Activity)
  const recipients = Array.isArray(doc.recipients) ? doc.recipients : [];
  const ids = new Set([doc.contact_id, ...recipients.map((r) => r?.contact_id)].filter(Boolean));
  for (const id of ids) {
    offer(id, doc.sent_at, "document");
    offer(id, doc.completed_at, "document");
    offer(id, doc.declined_at, "document");
  }
  for (const r of recipients) {
    if (!r?.contact_id) continue;
    for (const f of ["sent_at", "viewed_at", "signed_at", "declined_at"]) offer(r.contact_id, r[f], "document");
  }
}

/**
 * Works out (and with apply: writes) the last activity of every contact of one sub-account.
 * Returns { accountId, contacts, records, changes: [{ contactId, from, to, type }], written, byType }.
 */
async function backfillAccount(db, accountId, { apply = false, pageSize = DEFAULT_PAGE, now = Date.now(), idField = docIdField, concurrency = 20 } = {}) {
  const opts = { pageSize, idField };
  const contacts = new Map(); // id -> { stored (ms or null), legacy (ms or null), type }
  const { best, offer } = makeTally(now);
  const n = await scan(withSelect(db.collection("Contact").where("sub_account_id", "==", accountId), CONTACT_FIELDS), (id, c) => {
    contacts.set(id, { stored: LA.toMs(c.last_activity_at) });
    const legacy = LA.legacyLastActivity(c, now);
    if (legacy !== null) offer(id, legacy, legacyType(c));
  }, opts);

  const mine = (fn) => (id, rec) => { if (rec?.contact_id && contacts.has(rec.contact_id)) fn(rec); };
  const records = { contacts: n, activities: 0, appointments: 0, deals: 0, payments: 0, documents: 0 };
  const where = (coll, field, fields) => withSelect(db.collection(coll).where(field, "==", accountId), fields);
  records.activities = await scan(where("Activity", "sub_account_id", ACTIVITY_FIELDS), mine((a) => offerActivity(offer, a)), opts);
  records.appointments = await scan(where("Appointment", "sub_account_id", APPOINTMENT_FIELDS), mine((ap) => offerAppointment(offer, ap)), opts);
  records.deals = await scan(where("Deal", "sub_account_id", DEAL_FIELDS), mine((d) => offerDeal(offer, d)), opts);
  records.payments = await scan(where("PayTransaction", "account_id", PAYMENT_FIELDS), mine((p) => offerPayment(offer, p)), opts);
  records.payments += await scan(where("PayInvoice", "account_id", PAYMENT_FIELDS), mine((p) => offerPayment(offer, p, { invoice: true })), opts);
  // E-sign recipients can be contacts that are not the document's own contact_id: check them one by one.
  records.documents = await scan(where("Document", "sub_account_id", DOCUMENT_FIELDS), (id, doc) => offerDocument((cid, at, type) => {
    if (contacts.has(cid)) offer(cid, at, type);
  }, doc), opts);

  const changes = [];
  for (const [contactId, cand] of best) {
    const cur = contacts.get(contactId);
    if (!cur) continue;
    if (cur.stored !== null && cur.stored >= cand.at) continue;
    changes.push({ contactId, from: cur.stored === null ? null : new Date(cur.stored).toISOString(), to: new Date(cand.at).toISOString(), type: cand.type });
  }
  changes.sort((a, b) => (a.contactId < b.contactId ? -1 : 1));

  let written = 0;
  if (apply) {
    for (let i = 0; i < changes.length; i += concurrency) {
      const results = await Promise.all(changes.slice(i, i + concurrency).map((ch) => writeOne(db, accountId, ch, now)));
      written += results.filter((r) => r === "updated").length;
    }
  }
  const byType = {};
  for (const ch of changes) byType[ch.type || "(legacy)"] = (byType[ch.type || "(legacy)"] || 0) + 1;
  return { accountId, contacts: n, records, changes, written, byType };
}

/**
 * One contact, in a transaction: moves last_activity_at forward to the change's time (never back - a trigger may
 * have written a newer one since the scan). A legacy value of unknown kind leaves last_activity_type empty.
 */
async function writeOne(db, accountId, change, now) {
  const at = Date.parse(change.to);
  if (change.type) return LA.touchLastActivity(db, { contactId: change.contactId, subAccountId: accountId, type: change.type, at, now, coalesceMs: 0 });
  const ref = db.collection("Contact").doc(change.contactId);
  return db.runTransaction(async (tx) => {
    const snap = await tx.get(ref);
    if (!snap.exists) return "missing";
    const c = snap.data() || {};
    if (c.sub_account_id !== accountId) return "other_account";
    const cur = LA.toMs(c.last_activity_at);
    if (cur !== null && cur >= at) return "unchanged";
    tx.update(ref, { last_activity_at: new Date(at).toISOString(), last_activity_type: null });
    return "updated";
  });
}

/** Every sub-account (or the one asked for), with a summary line each. */
async function run(db, { account = null, apply = false, pageSize = DEFAULT_PAGE, verbose = false, log = console.log, now = Date.now(), idField = docIdField } = {}) {
  const ids = account ? [String(account)] : (await withSelect(db.collection("SubAccount"), []).get()).docs.map((d) => d.id).sort();
  log(`${ids.length} sub-account(s)${apply ? "" : " (dry run: add --apply to write)"}`);
  const totals = { accounts: 0, contacts: 0, changes: 0, written: 0 };
  for (const id of ids) {
    const started = Date.now();
    const out = await backfillAccount(db, id, { apply, pageSize, now, idField });
    totals.accounts += 1;
    totals.contacts += out.contacts;
    totals.changes += out.changes.length;
    totals.written += out.written;
    const kinds = Object.entries(out.byType).sort((a, b) => b[1] - a[1]).map(([k, v]) => `${k} ${v}`).join(", ");
    log(`  ${id}: ${out.contacts} contacts, ${out.changes.length} ${apply ? `to update, ${out.written} written` : "would change"}${kinds ? ` (${kinds})` : ""}; read ${out.records.activities} activities, ${out.records.appointments} appointments, ${out.records.deals} deals, ${out.records.payments} payments, ${out.records.documents} documents (${Date.now() - started} ms)`);
    if (verbose) for (const ch of out.changes) log(`    ${ch.contactId}: ${ch.from || "-"} -> ${ch.to} ${ch.type || "(legacy)"}`);
  }
  log(apply ? `Done: ${totals.written} of ${totals.changes} contacts updated in ${totals.accounts} sub-account(s).` : `Dry run done: ${totals.changes} contacts would change in ${totals.accounts} sub-account(s).`);
  return totals;
}

function parseArgs(argv) {
  return Object.fromEntries(argv.map((a) => {
    const [k, ...v] = a.replace(/^--/, "").split("=");
    return [k, v.length ? v.join("=") : true];
  }));
}

if (require.main === module) {
  const args = parseArgs(process.argv.slice(2));
  const pageSize = Math.max(50, Math.min(1000, Number(args.page) || DEFAULT_PAGE));
  const { db } = require("../src/lib/admin");
  run(db, { account: args.account && args.account !== true ? args.account : null, apply: args.apply === true, pageSize, verbose: Boolean(args.verbose) })
    .then(() => process.exit(0), (err) => {
      console.error(err);
      process.exit(1);
    });
}

module.exports = { backfillAccount, run, scan, makeTally, offerActivity, offerAppointment, offerDeal, offerPayment, offerDocument, legacyType, parseArgs, writeOne };
