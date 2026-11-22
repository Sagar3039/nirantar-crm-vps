/**
 * Field sweep 2026-11-22 (docs/audit/FIELD_SWEEP_2026-11-22.md), server side: fields the app reads that no server path
 * wrote, or wrote under another name / format.
 * Run with: cd functions && node --test test/field-sweep.test.js
 */
const test = require("node:test");
const assert = require("node:assert");
const { makeDb } = require("./helpers/memoryDb");
const { stub, stubFirestoreSdk } = require("./helpers/fakeFirestore");

const db = makeDb();
// memoryDb has no select() / batch(); the backfill script uses both.
const withSelect = (q) => ({ ...q, where: (...a) => withSelect(q.where(...a)), select: () => q });
const scriptDb = {
  ...db,
  collection: (p) => withSelect(db.collection(p)),
  batch: () => {
    const ops = [];
    return { update: (ref, d) => ops.push(() => ref.update(d)), commit: async () => { for (const op of ops) await op(); } };
  },
};

stubFirestoreSdk();
stub("../src/lib/admin.js", { db, admin: {} });
stub("../src/lib/rateLimit.js", { enforceRateLimit: async () => {} });
stub("../src/twilioMessaging.js", { deliverSms: async () => ({ sid: "SM1" }) });
stub("../src/mailbox.js", { MAILBOX_SECRETS: [], resolveSendingMailbox: async () => null, sendFromMailbox: async () => ({}) });

const jobs = require("../src/automation/opportunityJobs");
const { backfillAccount } = require("../scripts/contactOpportunityBackfill");
const { accountCurrency } = require("../src/lib/accountCurrency");
const dealModel = require("../src/lib/dealModel");
const M = require("../src/reporting/math");
const R = require("../src/reporting/rollup");
const { whenText, inAppEntry } = require("../src/automation/staffNotify");
const { captureItem, COMPONENTS } = require("../src/snapshots");
const { connectionLabel } = require("../src/conversations/meta/webhook");
const { documentPaymentUpdate, syncDocumentPayment } = require("../src/documents/paymentSync");

const reset = (seed = {}) => {
  db.store.clear();
  for (const [k, v] of Object.entries(seed)) db.store.set(k, JSON.parse(JSON.stringify(v)));
};
const get = (path) => db.store.get(path);

// ---- Contact opportunity columns (Deal -> Contact) -------------------------------------------------------------------

const deal = (o) => ({ sub_account_id: "s1", contact_id: "c1", pipeline_id: "p1", stage: "New", status: "open", value: 0, created_at: "2026-11-01T00:00:00.000Z", ...o });

test("contactDealSummary: open deals only; stage / pipeline of the newest open deal", () => {
  const deals = [
    { id: "d1", ...deal({ value: 1000, stage: "New", created_at: "2026-11-01T00:00:00.000Z" }) },
    { id: "d2", ...deal({ value: 2500.5, stage: "Proposal", created_at: "2026-11-05T00:00:00.000Z" }) },
    { id: "d3", ...deal({ value: 99999, status: "won", created_at: "2026-11-09T00:00:00.000Z" }) },
  ];
  assert.deepStrictEqual(jobs.contactDealSummary(deals, "Sales"), { opportunity_value: 3500.5, opportunity_stage: "Proposal", pipeline: "Sales" });
  assert.deepStrictEqual(jobs.contactDealSummary([{ id: "x", ...deal({ status: "lost", value: 5 }) }], "Sales"), { opportunity_value: 0, opportunity_stage: null, pipeline: null });
  assert.strictEqual(jobs.newestOpenDeal(deals).id, "d2");
});

test("dealSummaryChanged: only the fields the columns are built from", () => {
  const d = deal({ value: 10 });
  assert.strictEqual(jobs.dealSummaryChanged(null, d), true);
  assert.strictEqual(jobs.dealSummaryChanged(d, null), true);
  assert.strictEqual(jobs.dealSummaryChanged(d, { ...d, title: "Renamed", updated_at: "x" }), false);
  assert.strictEqual(jobs.dealSummaryChanged(d, { ...d, value: 11 }), true);
  assert.strictEqual(jobs.dealSummaryChanged(d, { ...d, status: "won" }), true);
  assert.strictEqual(jobs.dealSummaryChanged(d, { ...d, contact_id: "c2" }), true);
});

test("syncDealToContact keeps the contact's columns in step; idempotent; never across sub-accounts", async () => {
  reset({
    "Contact/c1": { sub_account_id: "s1", first_name: "Ann" },
    "Contact/c2": { sub_account_id: "s1", first_name: "Bo" },
    "Contact/cx": { sub_account_id: "s2", first_name: "Other tenant" },
    "Pipeline/p1": { sub_account_id: "s1", name: "Sales" },
    "Deal/d1": deal({ value: 1200, stage: "Qualified" }),
  });
  assert.strictEqual(await jobs.syncDealToContact("d1", null, get("Deal/d1")), 1);
  assert.deepStrictEqual(
    (({ opportunity_value, opportunity_stage, pipeline }) => ({ opportunity_value, opportunity_stage, pipeline }))(get("Contact/c1")),
    { opportunity_value: 1200, opportunity_stage: "Qualified", pipeline: "Sales" },
  );
  assert.strictEqual(get("Contact/c1").first_name, "Ann", "nothing else on the contact changes");

  // Re-running (a redelivered event) writes nothing.
  const writes = db.writes.length;
  assert.strictEqual(await jobs.syncDealToContact("d1", null, get("Deal/d1")), 0);
  assert.strictEqual(db.writes.length, writes);

  // Bookkeeping-only edits are ignored.
  const d1 = get("Deal/d1");
  assert.strictEqual(await jobs.syncDealToContact("d1", d1, { ...d1, title: "New title" }), 0);

  // Won: no longer open.
  db.store.set("Deal/d1", { ...d1, status: "won" });
  await jobs.syncDealToContact("d1", d1, get("Deal/d1"));
  assert.strictEqual(get("Contact/c1").opportunity_value, 0);
  assert.strictEqual(get("Contact/c1").opportunity_stage, null);
  assert.strictEqual(get("Contact/c1").pipeline, null);

  // Moved to another contact: both contacts are recomputed.
  const before = deal({ value: 300, contact_id: "c1" });
  db.store.set("Deal/d2", { ...before, contact_id: "c2" });
  await jobs.syncDealToContact("d2", before, get("Deal/d2"));
  assert.strictEqual(get("Contact/c2").opportunity_value, 300);
  assert.strictEqual(get("Contact/c1").opportunity_value, 0);

  // A deal pointing at another tenant's contact never writes there.
  db.store.set("Deal/d3", deal({ contact_id: "cx", value: 5 }));
  assert.strictEqual(await jobs.syncDealToContact("d3", null, get("Deal/d3")), 0);
  assert.strictEqual(get("Contact/cx").opportunity_value, undefined);
});

test("backfill script: dry run by default, --apply writes, a second run changes nothing", async () => {
  reset({
    "Contact/c1": { sub_account_id: "s1" },
    "Contact/c2": { sub_account_id: "s1", opportunity_value: 0, opportunity_stage: null, pipeline: null },
    "Pipeline/p1": { sub_account_id: "s1", name: "Sales" },
    "Deal/d1": deal({ value: 700, stage: "Won soon" }),
    "Deal/d2": deal({ contact_id: "c2", status: "lost", value: 9 }),
  });
  const dry = await backfillAccount(scriptDb, jobs, "s1", false);
  assert.deepStrictEqual(dry, { deals: 2, contacts: 2, changed: 1 });
  assert.strictEqual(get("Contact/c1").opportunity_value, undefined, "dry run writes nothing");
  const run = await backfillAccount(scriptDb, jobs, "s1", true);
  assert.strictEqual(run.changed, 1);
  assert.strictEqual(get("Contact/c1").opportunity_value, 700);
  assert.strictEqual(get("Contact/c1").pipeline, "Sales");
  assert.strictEqual((await backfillAccount(scriptDb, jobs, "s1", true)).changed, 0);
});

// ---- Currency defaults ---------------------------------------------------------------------------------------------

test("server currency: saved, else the country's, else INR (deal writers and reports no longer default to USD)", () => {
  assert.strictEqual(accountCurrency({ business_currency: "usd", country: "India" }), "USD");
  assert.strictEqual(accountCurrency({ country: "India" }), "INR");
  assert.strictEqual(accountCurrency({ country: "GB" }), "GBP");
  assert.strictEqual(accountCurrency({}), "INR");
  assert.strictEqual(accountCurrency(null), "INR");
  assert.strictEqual(dealModel.currencyFor({ country: "United States" }), "USD");
  assert.strictEqual(dealModel.currencyFor({}), "INR");
  assert.strictEqual(M.currencyOf({ country: "IN" }), "INR");
  assert.strictEqual(M.sharedCurrency([]), "INR");
  assert.strictEqual(M.sharedCurrency([{ country: "IN" }, { country: "US" }]), null);
});

// ---- Reports -------------------------------------------------------------------------------------------------------

test("sales report counts partly refunded payments and what was actually refunded", () => {
  const r = M.salesReport([], [
    { status: "succeeded", amount_cents: 1000 },
    { status: "partially_refunded", amount_cents: 2000, refunded_cents: 500 },
    { status: "refunded", amount_cents: 700, refunded_cents: 700 },
    { status: "succeeded", amount_cents: 5, mode: "test" },
  ]);
  assert.strictEqual(r.paymentsCount, 2);
  assert.strictEqual(r.collectedCents, 3000);
  assert.strictEqual(r.refundedCents, 1200);
});

test("contact roll-ups count unqualified contacts (and the version is bumped so roll-ups rebuild)", () => {
  assert.ok(R.ROLLUP_VERSION >= 2);
  const c = R.contribution("Contact", { sub_account_id: "s1", status: "unqualified", created_date: "2026-11-01T00:00:00.000Z" });
  assert.ok(c.entries.some(([path]) => path.join(".") === "contacts.status.unqualified"));
});

// ---- Staff notifications -------------------------------------------------------------------------------------------

test("notification times are in the sub-account's zone (IST by default), not UTC; date-only due dates stay dates", () => {
  const at = "2026-12-01T10:00:00.000Z";
  assert.match(whenText(at, "Asia/Kolkata"), /Dec 1, 2026, 3:30\sPM GMT\+5:30/);
  assert.match(whenText(at), /3:30\sPM GMT\+5:30/, "no zone saved: the product default");
  assert.match(whenText(at, "America/New_York"), /5:00\sAM EST/);
  assert.match(whenText(at, "America/New_York_EDT"), /5:00\sAM EST/, "legacy value");
  assert.strictEqual(whenText("2026-12-01", "America/Los_Angeles"), "Dec 1, 2026");
  assert.strictEqual(whenText(""), "");
  assert.strictEqual(whenText("nope"), "");
  const entry = inAppEntry("appointment_booked", { title: "Call", start_time: at }, { first_name: "Ann" }, "s1", "c1", { timeZone: "Asia/Kolkata" });
  assert.match(entry.body, /^Ann · Dec 1, 2026, 3:30\sPM GMT\+5:30$/);
  assert.doesNotMatch(entry.body, /UTC/);
});

// ---- Campaigns ---------------------------------------------------------------------------------------------------

test("a workflow adding a contact to a finished A/B campaign sends the winning subject (winner is stored as A / B)", () => {
  const { abWinnerSend } = require("../src/automation/runner");
  const { pickWinner } = require("../src/growth/abTest");
  const winner = pickWinner({ A: { sent: 10, opened: 1 }, B: { sent: 10, opened: 5 } });
  assert.strictEqual(winner, "B");
  const campaign = { subject: "Subject A", ab_test: { enabled: true, subject_b: "Subject B", winner } };
  assert.deepStrictEqual(abWinnerSend(campaign), { variant: "B", subjectOverride: "Subject B" });
  assert.deepStrictEqual(abWinnerSend({ ab_test: { enabled: true, subject_b: "x", winner: "A" } }), { variant: "A", subjectOverride: undefined });
  assert.deepStrictEqual(abWinnerSend({ ab_test: { enabled: true, subject_b: "x", winner: null } }), { variant: null, subjectOverride: undefined });
  assert.deepStrictEqual(abWinnerSend({}), { variant: null, subjectOverride: undefined });
});

// ---- Snapshots -----------------------------------------------------------------------------------------------------

test("snapshots do not carry a workflow's run counters to the copy", () => {
  const def = COMPONENTS.find((c) => c.key === "workflows");
  const item = captureItem(def, "w1", { name: "WF", steps: [], run_count: 9, completed_count: 7, failed_count: 2, stopped_count: 1, goal_count: 3, last_run_status: "failed", enrolled_total: 4 });
  for (const k of ["run_count", "completed_count", "failed_count", "stopped_count", "goal_count", "last_run_status", "enrolled_total"]) assert.ok(!(k in item), k);
  assert.strictEqual(item.name, "WF");
});

// ---- Meta (Facebook / Instagram) -----------------------------------------------------------------------------------

test("Meta contacts get the Page / Instagram account they wrote to (read by the conversation panel)", () => {
  assert.deepStrictEqual(connectionLabel("facebook", { page_name: "Acme Page" }), { facebook_page_name: "Acme Page" });
  assert.deepStrictEqual(connectionLabel("instagram", { ig_username: "@acme" }), { instagram_account_username: "acme" });
  assert.deepStrictEqual(connectionLabel("facebook", {}), {});
});

// ---- Documents -----------------------------------------------------------------------------------------------------

test("documentPaymentUpdate: only when a document's invoice turns paid", () => {
  const inv = { account_id: "s1", source: "document", document_id: "doc1", status: "paid", paid_at: "2026-11-20T10:00:00.000Z", amount_paid_cents: 150000, currency: "inr", number: "INV-7" };
  const u = documentPaymentUpdate("inv1", { ...inv, status: "sent" }, inv);
  assert.deepStrictEqual(u.patch, { "payment.status": "paid", "payment.paid_at": "2026-11-20T10:00:00.000Z", updated_at: "2026-11-20T10:00:00.000Z" });
  assert.deepStrictEqual(u.event.detail, { amount: 1500, currency: "INR", invoice_id: "inv1", invoice_number: "INV-7" });
  assert.strictEqual(u.event.type, "paid");
  assert.strictEqual(documentPaymentUpdate("inv1", inv, inv), null, "already paid");
  assert.strictEqual(documentPaymentUpdate("inv1", null, { ...inv, status: "sent" }), null);
  assert.strictEqual(documentPaymentUpdate("inv1", null, { ...inv, document_id: null }), null, "not a document invoice");
});

test("syncDocumentPayment marks the document paid once and adds one 'paid' timeline event", async () => {
  reset({
    "Document/doc1": { sub_account_id: "s1", status: "completed", payment: { enabled: true, invoice_id: "inv1", invoice_token: "t" } },
    "Document/doc2": { sub_account_id: "s2", payment: { invoice_id: "inv2" } },
  });
  const inv = { account_id: "s1", source: "document", document_id: "doc1", status: "paid", paid_at: "2026-11-20T10:00:00.000Z", total_cents: 4900, currency: "usd" };
  assert.strictEqual(await syncDocumentPayment("inv1", { ...inv, status: "sent" }, inv, { db }), true);
  assert.strictEqual(get("Document/doc1").payment.status, "paid");
  assert.strictEqual(get("Document/doc1").payment.paid_at, "2026-11-20T10:00:00.000Z");
  assert.strictEqual(get("Document/doc1").payment.invoice_token, "t", "the rest of payment is kept");
  assert.deepStrictEqual(get("DocumentEvent/paid_inv1").detail, { amount: 49, currency: "USD", invoice_id: "inv1", invoice_number: null });
  // Redelivered: nothing more.
  assert.strictEqual(await syncDocumentPayment("inv1", { ...inv, status: "sent" }, inv, { db }), false);
  // Another tenant's document is never touched; a replaced invoice does not mark the document.
  assert.strictEqual(await syncDocumentPayment("inv2", { ...inv, status: "sent" }, { ...inv, document_id: "doc2" }, { db }), false);
  assert.strictEqual(get("Document/doc2").payment.status, undefined);
  reset({ "Document/doc1": { sub_account_id: "s1", payment: { invoice_id: "newer" } } });
  assert.strictEqual(await syncDocumentPayment("inv1", { ...inv, status: "sent" }, inv, { db }), false);
});

test("document payment backfill: dry run by default, then marks documents paid before the trigger existed", async () => {
  const { backfillDocumentPayments } = require("../scripts/documentPaymentBackfill");
  const sync = require("../src/documents/paymentSync");
  reset({
    "PayInvoice/i1": { account_id: "s1", source: "document", document_id: "doc1", status: "paid", total_cents: 1000, currency: "inr", paid_at: "2026-11-01T00:00:00.000Z" },
    "PayInvoice/i2": { account_id: "s1", source: "document", document_id: "doc2", status: "sent", total_cents: 1000 },
    "PayInvoice/i3": { account_id: "s1", status: "paid", total_cents: 5 },
    "Document/doc1": { sub_account_id: "s1", payment: { invoice_id: "i1" } },
    "Document/doc2": { sub_account_id: "s1", payment: { invoice_id: "i2" } },
  });
  assert.deepStrictEqual(await backfillDocumentPayments(db, sync, false), { invoices: 1, pending: 1, written: 0 });
  assert.strictEqual(get("Document/doc1").payment.status, undefined);
  assert.deepStrictEqual(await backfillDocumentPayments(db, sync, true), { invoices: 1, pending: 1, written: 1 });
  assert.strictEqual(get("Document/doc1").payment.status, "paid");
  assert.strictEqual(get("Document/doc2").payment.status, undefined);
  assert.deepStrictEqual(await backfillDocumentPayments(db, sync, true), { invoices: 1, pending: 0, written: 0 });
});
