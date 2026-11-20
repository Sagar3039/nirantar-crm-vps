// Nightly reconciliation (B18, src/billing/reconcile.js) with a fake provider: every mismatch type is classified,
// stuck-pending invoices are settled through the engine's applyPaymentOutcome exactly once, nothing else moves money,
// and the mock / an unconfigured Razorpay does nothing but log once.
// Run with: cd functions && node --test test/billing-reconcile.test.js
const test = require("node:test");
const assert = require("node:assert");
const core = require("../src/billing/core");
const { createReconciler, reportDate } = require("../src/billing/reconcile");
const { createBillingService } = require("../src/billing/service");
const { fromLegacy } = require("../src/billing/providers/legacy");
const { unavailableProvider } = require("../src/billing/providers/types");
const { createRazorpayProvider } = require("../src/billing/providers/razorpay");
const { createRazorpayClient } = require("../src/billing/providers/razorpayClient");
const { mock } = require("../src/billing/provider");
const { makeDb } = require("./helpers/memoryDb");

const T0 = Date.UTC(2026, 10, 20, 0, 30); // 06:00 IST, 20 Nov 2026
const DAY = core.DAY;
const MICROS = core.MICROS_PER_CENT;
const iso = (ms) => new Date(ms).toISOString();
const clone = (o) => JSON.parse(JSON.stringify(o));

/** Payment / refund summaries exactly as the Razorpay adapter's listPayments / listRefunds / fetchPayment return them. */
const pay = (id, extra = {}) => ({
  paymentId: id, orderId: `order_${id}`, status: "succeeded", rawStatus: "captured", captured: true, amountMinor: 100000,
  amountRefundedMinor: 0, currency: "inr", method: "card", reference: null, createdAt: T0 - DAY, failure: null, ...extra,
});
const refund = (id, paymentId, extra = {}) => ({ refundId: id, paymentId, amountMinor: 20000, currency: "inr", status: "succeeded", createdAt: T0 - DAY / 2, ...extra });

function fakeProvider({ payments = [], refunds = [], older = [], latest = {}, orderPayments = {} } = {}) {
  const calls = { listPayments: [], listRefunds: [], fetchPayment: [], fetchOrderPayments: [] };
  const known = new Map([...older, ...payments].map((p) => [p.paymentId, p]));
  const inWindow = (x, from, to) => x.createdAt >= from && x.createdAt <= to;
  return {
    name: "razorpay", configured: true, live: false, mode: "test", capabilities: {}, calls,
    async listPayments({ from, to, count, skip }) {
      calls.listPayments.push({ from, to, count, skip });
      return { items: payments.filter((p) => inWindow(p, from, to)).slice(skip, skip + count).map(clone) };
    },
    async listRefunds({ from, to, count, skip }) {
      calls.listRefunds.push({ from, to, count, skip });
      return { items: refunds.filter((r) => inWindow(r, from, to)).slice(skip, skip + count).map(clone) };
    },
    async fetchPayment({ paymentId }) {
      calls.fetchPayment.push(paymentId);
      const p = latest[paymentId] || known.get(paymentId);
      if (!p) throw Object.assign(new Error("The id provided does not exist"), { code: "not-found" });
      return clone(p);
    },
    async fetchOrderPayments({ orderId }) {
      calls.fetchOrderPayments.push(orderId);
      return clone(orderPayments[orderId] || []);
    },
  };
}

const paidInv = (id, extra = {}) => ({
  [`BillingInvoice/${id}`]: {
    account_key: "agency_A", agency_id: "A", type: "subscription", description: "Unlimited subscription", currency: "inr",
    total_minor: 100000, total_cents: 100000, status: "paid", provider: "razorpay", provider_charge_id: `pay_${id.replace(/^inv_/, "")}`,
    paid_at: iso(T0 - DAY), created_at: iso(T0 - DAY), attempt_status: "succeeded", attempt_key: `${id}_a1`, ...extra,
  },
});
const order = (orderId, reference, kind = "recurring", extra = {}) => ({
  [`BillingProviderOrder/razorpay_${orderId}`]: { provider: "razorpay", order_id: orderId, kind, reference, account_key: "agency_A", ...extra },
});

/** One dataset with one of every mismatch (and things that must NOT be flagged). */
function dataset() {
  const docs = {
    "Agency/A": { name: "Acme" },
    "Agency/B": { name: "Beta" },
    "BillingAccount/agency_A": {
      scope: "agency", owner_id: "A", agency_id: "A", currency: "inr", status: "active", plan_kind: "platform", plan_id: "unlimited", interval: "monthly",
      wallet: { balance_micros: 0, auto_recharge: { enabled: true, threshold_cents: 10000, amount_cents: 50000 }, block_on_empty: true },
      auto_recharge_state: { pending_invoice: "ar_stuck", pending_since: T0 - 4 * DAY },
    },
    "BillingAccount/agency_B": {
      scope: "agency", owner_id: "B", agency_id: "B", currency: "inr", status: "active", plan_kind: "platform", plan_id: "unlimited", interval: "monthly",
      current_period_start: T0 - 34 * DAY, current_period_end: T0 - 4 * DAY, attempt_count: 0, wallet: { balance_micros: 0 },
    },
    // all good: paid, captured, same amount and currency
    ...paidInv("inv_ok"), ...order("order_pay_ok", "inv_ok"),
    // (a) captured, invoice still open
    ...paidInv("inv_open", { status: "open", paid_at: null, provider_charge_id: null, attempt_status: "failed" }), ...order("order_pay_open", "inv_open"),
    // (a) captured a second time for an invoice another payment already paid
    ...order("order_pay_dup", "inv_ok"),
    // (b) paid with no provider payment id / with a payment the provider says failed
    ...paidInv("inv_nopay", { provider_charge_id: null }),
    ...paidInv("inv_failedpay"),
    // (c) amount / currency differ
    ...paidInv("inv_amt"), ...order("order_pay_amt", "inv_amt"),
    ...paidInv("inv_cur"), ...order("order_pay_cur", "inv_cur"),
    // (d) top-up refunds: one recorded with its wallet debit (fine), one without, one for another amount, one failed
    ...paidInv("inv_top", { type: "wallet_topup", description: "Wallet top-up", status: "partially_refunded", refunds: { rf_wallet: { amount: 20000, status: "succeeded" } } }), ...order("order_pay_top", "inv_top"),
    ...paidInv("inv_top2", {
      type: "wallet_topup", description: "Wallet top-up", status: "partially_refunded",
      refunds: { rf_fine: { amount: 20000, status: "succeeded" }, rf_amt: { amount: 10000, status: "succeeded" }, rf_fail: { amount: 5000, status: "succeeded" } },
    }), ...order("order_pay_top2", "inv_top2"),
    "WalletTransaction/w1": { account_key: "agency_A", type: "refund", ref: "refund:rf_fine", amount_micros: -20000 * MICROS },
    "WalletTransaction/w2": { account_key: "agency_A", type: "refund", ref: "refund:rf_amt", amount_micros: -10000 * MICROS },
    "WalletTransaction/w3": { account_key: "agency_A", type: "refund", ref: "refund:rf_fail", amount_micros: -5000 * MICROS },
    // saved-method authorisations (INR 1): one refunded (fine), one kept
    ...order("order_pay_setup", "pm_x", "setup"), ...order("order_pay_setup2", "pm_y", "setup"),
    // (e) an auto-recharge debit whose webhook never came: the provider has captured it
    "BillingInvoice/ar_stuck": {
      account_key: "agency_A", agency_id: "A", type: "wallet_topup", description: "Wallet auto-recharge", lines: [{ description: "Wallet auto-recharge", amount_cents: 50000 }],
      total_minor: 50000, total_cents: 50000, currency: "inr", status: "pending", provider: "razorpay", attempt_count: 1, attempt_key: "ar_stuck_a1",
      attempt_status: "pending", attempt_mode: "auto", attempt_started_at: iso(T0 - 4 * DAY), created_at: iso(T0 - 4 * DAY), credit_used_minor: 0, credit_created_minor: 0,
      on_paid: { kind: "wallet_credit", amount_micros: 50000 * MICROS, tx_type: "auto_recharge", tx_description: "Auto-recharge" }, on_failed: "auto_recharge",
      provider_charge_id: "pay_stuck", provider_order_id: "order_pay_stuck",
    },
    ...order("order_pay_stuck", "ar_stuck"),
    // (e) a renewal with no payment id recorded (crash after the order): found through the order, failed at the provider
    "BillingInvoice/rn_s2": {
      account_key: "agency_B", agency_id: "B", type: "subscription", description: "Unlimited subscription", lines: [{ description: "Unlimited (monthly)", amount_cents: 120000 }],
      total_minor: 120000, total_cents: 120000, currency: "inr", status: "pending", provider: "razorpay", attempt_count: 1, attempt_key: "rn_s2_a1",
      attempt_status: "pending", attempt_mode: "auto", attempt_started_at: iso(T0 - 4 * DAY), created_at: iso(T0 - 4 * DAY), credit_used_minor: 0, credit_created_minor: 0,
      on_paid: { kind: "renewal", period_start: T0 - 4 * DAY, period_end: T0 + 26 * DAY, interval: "monthly" }, on_failed: "dunning",
      provider_charge_id: null, provider_order_id: null,
    },
    ...order("order_s2", "rn_s2", "recurring", { account_key: "agency_B", attempt_key: "rn_s2_a1" }),
    // (e) still being processed at the provider: flagged, not applied
    ...paidInv("rn_s3", { status: "pending", paid_at: null, provider_charge_id: "pay_s3", attempt_status: "pending", attempt_mode: "auto", attempt_started_at: iso(T0 - 5 * DAY), on_failed: "dunning" }),
    // a young pending invoice (the debit is due in ~36 h): left alone
    ...paidInv("rn_young", { status: "pending", paid_at: null, provider_charge_id: "pay_young", attempt_status: "pending", attempt_started_at: iso(T0 - 60 * 60 * 1000) }),
    // an old mock-era invoice: not this provider's business
    ...paidInv("inv_mock", { provider: "mock", provider_charge_id: "mock_ch_1" }),
  };
  const payments = [
    pay("pay_ok"), pay("pay_open"), pay("pay_dup"), pay("pay_amt", { amountMinor: 90000 }), pay("pay_cur", { currency: "usd" }),
    pay("pay_top", { amountRefundedMinor: 20000, rawStatus: "captured" }), pay("pay_top2", { amountRefundedMinor: 30000 }),
    pay("pay_orphan", { orderId: "order_nobody" }),
    pay("pay_setup", { amountMinor: 100, amountRefundedMinor: 100, rawStatus: "refunded", createdAt: T0 - 3 * DAY }),
    pay("pay_setup2", { amountMinor: 100, createdAt: T0 - 3 * DAY }),
    pay("pay_auth", { orderId: null, status: "pending", rawStatus: "authorized", captured: false, createdAt: T0 - 2 * DAY }),
    pay("pay_failedtry", { status: "failed", rawStatus: "failed", captured: false }),
    pay("pay_stuck", { status: "pending", rawStatus: "created", captured: false, amountMinor: 50000, createdAt: T0 - 4 * DAY }), // the listing is stale
    pay("pay_young", { status: "pending", rawStatus: "created", captured: false, createdAt: T0 - 60 * 60 * 1000 }),
  ];
  const refunds = [
    refund("rf_missing", "pay_ok"), refund("rf_wallet", "pay_top"), refund("rf_fine", "pay_top2"), refund("rf_amt", "pay_top2", { amountMinor: 15000 }),
    refund("rf_fail", "pay_top2", { amountMinor: 5000, status: "failed" }), refund("rf_setup", "pay_setup", { amountMinor: 100 }),
    refund("rf_pending", "pay_ok", { status: "pending" }),
  ];
  return {
    docs, payments, refunds,
    older: [pay("pay_failedpay", { status: "failed", rawStatus: "failed", captured: false, createdAt: T0 - 20 * DAY }), pay("pay_s3", { status: "pending", rawStatus: "created", captured: false, createdAt: T0 - 5 * DAY })],
    latest: { pay_stuck: pay("pay_stuck", { amountMinor: 50000, createdAt: T0 - 4 * DAY }) },
    orderPayments: { order_s2: [pay("pay_s2", { orderId: "order_s2", status: "failed", rawStatus: "failed", captured: false, amountMinor: 120000, failure: { code: "BAD_REQUEST_ERROR", message: "Payment failed" } })] },
  };
}

function setup({ data = dataset(), options = {}, sleep } = {}) {
  const db = makeDb(data.docs);
  const provider = fakeProvider(data);
  const svc = createBillingService({ db, provider: fromLegacy(mock, { name: "mock" }), clock: () => T0 });
  const applied = [];
  const alerts = [];
  const sleeps = [];
  const logs = [];
  const reconciler = createReconciler({
    db, provider, clock: () => T0,
    applyPaymentOutcome: async (args) => { applied.push(args); return svc.applyPaymentOutcome(args); },
    alert: async (report) => { alerts.push(report); return { status: "done" }; },
    sleep: sleep || (async (ms) => { sleeps.push(ms); }),
    logger: { info: (...a) => logs.push(a.join(" ")), warn: (...a) => logs.push(a.join(" ")), error: () => {}, log: () => {} },
    options: { pageDelayMs: 0, fetchDelayMs: 0, ...options },
  });
  return { db, provider, svc, reconciler, applied, alerts, sleeps, logs };
}

const moneyDocs = (db, skip = []) => [...db.store.entries()]
  .filter(([k]) => /^(BillingInvoice|BillingAccount|WalletTransaction)\//.test(k) && !skip.some((s) => k.endsWith(`/${s}`)))
  .sort(([a], [b]) => (a < b ? -1 : 1));

test("classifies every mismatch type, settles stuck-pending invoices through the outcome path, and changes nothing else", async () => {
  const { db, provider, reconciler, applied, alerts } = setup();
  const before = JSON.stringify(moneyDocs(db, ["ar_stuck", "rn_s2", "agency_A", "agency_B"]));
  const report = await reconciler.run();

  assert.strictEqual(report.date, "2026-11-20");
  assert.strictEqual(report.complete, true);
  assert.deepStrictEqual(report.counts, {
    captured_without_invoice: 1, // pay_orphan
    captured_invoice_unpaid: 1, // pay_open -> inv_open
    duplicate_capture: 1, // pay_dup -> inv_ok
    paid_without_payment: 1, // inv_nopay
    paid_payment_not_captured: 1, // inv_failedpay -> pay_failedpay (failed)
    amount_mismatch: 1, // pay_amt vs inv_amt (seen from both sides, reported once)
    currency_mismatch: 1, // pay_cur
    refund_not_recorded: 1, // rf_missing
    refund_not_in_wallet: 1, // rf_wallet
    refund_amount_mismatch: 1, // rf_amt
    refund_failed_not_recorded: 1, // rf_fail
    stuck_pending: 3, // ar_stuck (applied paid), rn_s2 (applied failed), rn_s3 (still processing)
    setup_not_refunded: 1, // pay_setup2
    authorized_not_captured: 1, // pay_auth
  });
  const byType = (t) => report.findings.filter((f) => f.type === t);
  assert.deepStrictEqual(byType("captured_without_invoice")[0], {
    type: "captured_without_invoice", check: "a", severity: "medium", payment_id: "pay_orphan", order_id: "order_nobody",
    provider_amount_minor: 100000, provider_currency: "inr", detail: "unknown_order",
  });
  assert.strictEqual(byType("duplicate_capture")[0].invoice_id, "inv_ok");
  assert.deepStrictEqual([byType("amount_mismatch")[0].amount_minor, byType("amount_mismatch")[0].provider_amount_minor], [100000, 90000]);
  assert.deepStrictEqual([byType("currency_mismatch")[0].currency, byType("currency_mismatch")[0].provider_currency], ["inr", "usd"]);
  assert.strictEqual(byType("paid_payment_not_captured")[0].provider_status, "failed");
  assert.deepStrictEqual(byType("refund_amount_mismatch")[0], { type: "refund_amount_mismatch", check: "c", severity: "high", refund_id: "rf_amt", payment_id: "pay_top2", invoice_id: "inv_top2", account_key: "agency_A", amount_minor: 10000, provider_amount_minor: 15000 });
  for (const f of report.findings) assert.ok(["a", "b", "c", "d", "e", "other"].includes(f.check));
  assert.deepStrictEqual(byType("stuck_pending").map((f) => [f.invoice_id, f.detail, f.severity]).sort(), [
    ["ar_stuck", "applied_paid", "low"], ["rn_s2", "applied_failed", "low"], ["rn_s3", "not_final_at_provider", "medium"],
  ]);
  assert.ok(!byType("stuck_pending").some((f) => f.invoice_id === "rn_young"), "a young pending debit is left alone");

  // (e) through applyPaymentOutcome, with the provider's LATEST state (the listing still said "created").
  assert.deepStrictEqual(applied.map((a) => [a.reference, a.status, a.source, a.amountMinor]).sort(), [["ar_stuck", "succeeded", "reconcile", 50000], ["rn_s2", "failed", "reconcile", null]]);
  assert.ok(provider.calls.fetchPayment.includes("pay_stuck"));
  assert.deepStrictEqual(provider.calls.fetchOrderPayments, ["order_s2"]);
  assert.strictEqual(report.resolved, 2);
  const stuck = db.store.get("BillingInvoice/ar_stuck");
  assert.deepStrictEqual([stuck.status, stuck.provider_charge_id], ["paid", "pay_stuck"]);
  assert.strictEqual(db.store.get("BillingAccount/agency_A").wallet.balance_micros, 50000 * MICROS, "the auto-recharge credited the wallet");
  assert.strictEqual(db.store.get("WalletTransaction/wtx_ar_stuck").amount_micros, 50000 * MICROS);
  assert.strictEqual(db.store.get("BillingInvoice/rn_s2").status, "open");
  assert.strictEqual(db.store.get("BillingAccount/agency_B").status, "past_due", "the failed renewal entered dunning like a webhook would");

  // Nothing else moved: every other invoice, account and wallet row is exactly as it was.
  assert.strictEqual(JSON.stringify(moneyDocs(db, ["ar_stuck", "rn_s2", "agency_A", "agency_B", "wtx_ar_stuck"])), before);

  // Report: written once per day, server-only data (ids, amounts, statuses), alert sent.
  const stored = db.store.get("BillingReconciliation/2026-11-20");
  assert.strictEqual(stored.findings_total, 16);
  assert.strictEqual(stored.findings.length, 16);
  assert.deepStrictEqual(stored.window, { from: iso(T0 - 7 * DAY), to: iso(T0), days: 7 });
  assert.ok(!JSON.stringify(stored).includes("@"));
  assert.strictEqual(alerts.length, 1);
  assert.strictEqual(stored.alerted, true);
});

test("stuck-pending resolution happens exactly once: a second run (or a webhook arriving later) applies nothing more", async () => {
  const { db, svc, reconciler, applied } = setup();
  await reconciler.run();
  const balance = db.store.get("BillingAccount/agency_A").wallet.balance_micros;
  const second = await reconciler.run();
  assert.strictEqual(applied.length, 2, "nothing is pending any more, so nothing is applied again");
  assert.strictEqual(second.resolved, 0);
  assert.ok(!second.findings.some((f) => f.invoice_id === "ar_stuck"));
  // The late webhook for the same payment is a no-op in the engine.
  const late = await svc.applyPaymentOutcome({ reference: "ar_stuck", status: "succeeded", paymentId: "pay_stuck", amountMinor: 50000, currency: "inr", source: "webhook" });
  assert.strictEqual(late.already, "paid");
  assert.strictEqual(db.store.get("BillingAccount/agency_A").wallet.balance_micros, balance);
  assert.strictEqual([...db.store.keys()].filter((k) => k.startsWith("WalletTransaction/wtx_ar_stuck")).length, 1);
});

test("a clean night: report written, no alert", async () => {
  const data = { docs: { ...paidInv("inv_ok"), ...order("order_pay_ok", "inv_ok") }, payments: [pay("pay_ok")], refunds: [] };
  const { db, reconciler, alerts } = setup({ data });
  const report = await reconciler.run();
  assert.strictEqual(report.findings_total, 0);
  assert.strictEqual(alerts.length, 0);
  assert.strictEqual(db.store.get("BillingReconciliation/2026-11-20").alerted, false);
  assert.deepStrictEqual(report.totals, { provider_payments: 1, captured: 1, provider_refunds: 0, paid_invoices_checked: 1, pending_invoices_checked: 0, fetches: 0 });
});

test("lists page by page with a pause between pages, and stops at the page cap (report says incomplete)", async () => {
  const payments = Array.from({ length: 5 }, (_, i) => pay(`p${i}`, { orderId: null, status: "failed", rawStatus: "failed", captured: false }));
  const { provider, reconciler, sleeps } = setup({ data: { docs: {}, payments, refunds: [] }, options: { pageSize: 2, pageDelayMs: 250 } });
  const r = await reconciler.run();
  assert.deepStrictEqual(provider.calls.listPayments.map((c) => [c.skip, c.count]), [[0, 2], [2, 2], [4, 2]]);
  assert.deepStrictEqual(sleeps.filter((ms) => ms === 250).length, 2, "a pause before each further page");
  assert.strictEqual(r.totals.provider_payments, 5);
  assert.strictEqual(r.complete, true);
  assert.strictEqual(provider.calls.listPayments[0].from, T0 - 7 * DAY);

  const capped = setup({ data: { docs: {}, payments, refunds: [] }, options: { pageSize: 2, maxPages: 2 } });
  const r2 = await capped.reconciler.run();
  assert.strictEqual(capped.provider.calls.listPayments.length, 2);
  assert.strictEqual(r2.complete, false);
});

test("BillingConfig/reconcile sets the window and the pending threshold", async () => {
  const data = dataset();
  data.docs["BillingConfig/reconcile"] = { days: 2, pending_hours: 24 * 6 };
  const { provider, reconciler, applied } = setup({ data });
  const r = await reconciler.run();
  assert.strictEqual(provider.calls.listPayments[0].from, T0 - 2 * DAY);
  assert.strictEqual(r.pending_threshold_hours, 144);
  assert.strictEqual(applied.length, 0, "4-day-old pending invoices are under a 6-day threshold");
});

test("mock provider or Razorpay not configured: nothing but one log line, no report, no reads of billing data", async () => {
  const db = makeDb({});
  const logs = [];
  const logger = { info: (m) => logs.push(m), warn: (m) => logs.push(m) };
  const mk = (provider) => createReconciler({ db, provider, applyPaymentOutcome: async () => assert.fail("never"), logger });
  const m = mk(fromLegacy(mock, { name: "mock" }));
  assert.deepStrictEqual(await m.run(), { skipped: "the mock provider moves no money" });
  await m.run();
  await mk(fromLegacy(mock, { name: "mock" })).run();
  const rz = mk(unavailableProvider({ name: "razorpay", problem: "RAZORPAY_KEY_SECRET is not available to this function." }));
  assert.match((await rz.run()).skipped, /razorpay is not configured/);
  await rz.run();
  assert.strictEqual(logs.length, 2, "one line per reason, however many runs");
  assert.match(logs[0], /\[billingReconcile\] skipped: the mock provider moves no money/);
  assert.strictEqual(db.writes.length, 0);
});

test("report date is the IST calendar day", () => {
  assert.strictEqual(reportDate(Date.UTC(2026, 10, 19, 22, 30)), "2026-11-20"); // 04:00 IST on the 20th
  assert.strictEqual(reportDate(Date.UTC(2026, 10, 20, 17, 0)), "2026-11-20");
});

// ------------------------------------------------------------- Razorpay adapter ----
test("Razorpay adapter: listPayments / listRefunds / fetchOrderPayments page with from/to in seconds and return no contact data", async () => {
  const calls = [];
  const entity = {
    id: "pay_1", entity: "payment", amount: 150000, currency: "INR", status: "captured", order_id: "order_1", method: "upi", amount_refunded: 0,
    captured: true, email: "someone@example.com", contact: "+919999999999", vpa: "someone@okhdfc", notes: { reference: "rn_abc" }, created_at: 1763600000,
  };
  const fetchImpl = async (url) => {
    const u = new URL(url);
    calls.push({ path: u.pathname, q: Object.fromEntries(u.searchParams) });
    const body = u.pathname.endsWith("/refunds")
      ? { entity: "collection", count: 1, items: [{ id: "rfnd_1", entity: "refund", amount: 5000, currency: "INR", payment_id: "pay_1", status: "processed", created_at: 1763600100 }] }
      : { entity: "collection", count: 1, items: [entity] };
    return { ok: true, status: 200, text: async () => JSON.stringify(body) };
  };
  const client = createRazorpayClient({ keyId: "rzp_test_X", keySecret: "s", fetchImpl, sleep: async () => {} });
  const p = createRazorpayProvider({ keyId: "rzp_test_X", keySecret: "s", client });
  const page = await p.listPayments({ from: Date.UTC(2026, 10, 13), to: Date.UTC(2026, 10, 20), count: 500, skip: 200 });
  assert.deepStrictEqual(calls[0], { path: "/v1/payments", q: { from: String(Date.UTC(2026, 10, 13) / 1000), to: String(Date.UTC(2026, 10, 20) / 1000), count: "100", skip: "200" } });
  assert.deepStrictEqual(page.items[0], {
    paymentId: "pay_1", orderId: "order_1", status: "succeeded", rawStatus: "captured", captured: true, amountMinor: 150000, amountRefundedMinor: 0,
    currency: "inr", method: "upi", reference: "rn_abc", createdAt: 1763600000000, failure: null,
  });
  assert.ok(!JSON.stringify(page).includes("@") && !JSON.stringify(page).includes("+91"), "no e-mail, phone or VPA");
  const rf = await p.listRefunds({ from: 0, to: 1000 });
  assert.strictEqual(calls[1].path, "/v1/refunds");
  assert.deepStrictEqual(rf.items[0], { refundId: "rfnd_1", paymentId: "pay_1", amountMinor: 5000, currency: "inr", status: "succeeded", createdAt: 1763600100000 });
  const op = await p.fetchOrderPayments({ orderId: "order_1" });
  assert.strictEqual(calls[2].path, "/v1/orders/order_1/payments");
  assert.strictEqual(op[0].paymentId, "pay_1");
});
