// Billing engine on the provider interface: pending invoice before every charge, one idempotent outcome path,
// Razorpay async debits + webhooks, the INR 15,000 rule, single-flight auto-recharge, paginated tick, fail-closed.
// memoryDb has real transaction semantics (concurrent transactions retry), so the races here are real races.
// Run with: cd functions && node --test test/billing-engine.test.js
const test = require("node:test");
const assert = require("node:assert");
const core = require("../src/billing/core");
const { mock } = require("../src/billing/provider");
const { createBillingService } = require("../src/billing/service");
const { fromLegacy } = require("../src/billing/providers/legacy");
const { createRazorpayClient } = require("../src/billing/providers/razorpayClient");
const { createRazorpayProvider } = require("../src/billing/providers/razorpay");
const { resolveProvider } = require("../src/billing/providers/registry");
const { handleRazorpayWebhook } = require("../src/billing/razorpayWebhook");
const { makeDb } = require("./helpers/memoryDb");
const { fakeRazorpay } = require("./helpers/fakeRazorpay");

const T0 = Date.UTC(2026, 10, 1);
const quiet = { error: () => {}, warn: () => {}, log: () => {} };
const MICROS = core.MICROS_PER_CENT; // per paisa / cent
const GOOD = { number: "4242 4242 4242 4242", exp_month: 12, exp_year: 2099, cvc: "123", name: "Test" };

// Test fixtures only: the engine never has INR prices of its own (BillingConfig/prices is set by the owner).
const INR_PRICES = {
  INR: {
    team: { month: 1200000, year: 12000000 },
    starter: { month: 800000, year: 8000000 },
    unlimited: { month: 1200000, year: 12000000 },
    agency_pro: { month: 2000000, year: 20000000 }, // above the INR 15,000 automatic-debit limit
    addons: { workflow_premium: { month: 50000 }, conversation_ai: 300000 },
    pause: { month: 150000 },
    wallet: { topup_min: 50000, topup_max: 1500000 },
    usage: { sms_outbound: 50000, email: 500 },
  },
};

function seed(extra = {}) {
  return { "Agency/A": { name: "Agency A", owner_email: "o@a.com" }, "SubAccount/s1": { name: "Client One", agency_id: "A", email: "c@one.com" }, ...extra };
}

function setupRp({ prices = INR_PRICES, wrap = (p) => p } = {}) {
  const clock = { t: T0 };
  const rp = fakeRazorpay({ now: () => clock.t });
  const client = createRazorpayClient({ keyId: rp.keyId, keySecret: rp.keySecret, fetchImpl: rp.fetch, sleep: async () => {} });
  const real = createRazorpayProvider({ keyId: rp.keyId, keySecret: rp.keySecret, webhookSecret: rp.webhookSecret, client, clock: () => clock.t });
  const provider = wrap(real);
  const db = makeDb(seed(prices ? { "BillingConfig/prices": prices } : {}));
  const svc = createBillingService({ db, provider, clock: () => clock.t });
  const hook = (body, opts) => {
    const { rawBody, headers } = rp.signed(body, opts);
    return handleRazorpayWebhook({ rawBody, headers, provider, svc, db, clock: () => clock.t, logger: quiet });
  };
  return { clock, rp, provider, db, svc, hook };
}

/** The mock behind the interface, counting the charges that reached it. */
function countingMock(over = {}) {
  const charges = [];
  const legacy = { ...mock, charge: async (a) => { charges.push(a); return mock.charge(a); }, ...over };
  return { provider: fromLegacy(legacy, { name: "mock" }), charges };
}

function setupMock({ provider } = {}) {
  const clock = { t: T0 };
  const m = provider ? { provider, charges: null } : countingMock();
  const db = makeDb(seed());
  const svc = createBillingService({ db, provider: m.provider, clock: () => clock.t });
  return { clock, db, svc, charges: m.charges, provider: m.provider };
}

async function addMandate(ctx, key = "agency_A", method = "card", opts = {}) {
  const { checkout } = await ctx.svc.startPaymentMethodSetup(key, { method });
  const paid = ctx.rp.payCheckout(checkout.order_id, { method, ...opts });
  const r = await ctx.svc.completePaymentMethodSetup(key, paid);
  return { ...r, checkout, paid };
}

const invoices = async (svc, key = "agency_A") => svc.listInvoices(key);
const events = (db, type) => [...db.store.entries()].filter(([k, v]) => k.startsWith("BillingEvent/") && v.type === type).length;

// ---------------------------------------------------------------- setup ----
test("Razorpay setup: Checkout mandate saved as the default method, INR 1 authorisation refunded, completion idempotent", async () => {
  const ctx = setupRp();
  const { svc, rp, db } = ctx;
  const acc = await svc.ensureAccount("agency_A");
  assert.equal(acc.currency, "inr");
  assert.equal(acc.customer_id, null, "no Razorpay customer until a method is set up");
  await assert.rejects(svc.addPaymentMethod("agency_A", GOOD), /secure checkout/);

  const { checkout, reference } = await svc.startPaymentMethodSetup("agency_A", { method: "card" });
  assert.deepEqual([checkout.key, checkout.currency, checkout.amount, checkout.recurring], [rp.keyId, "INR", 100, "1"]);
  assert.match(checkout.customer_id, /^cust_/);
  assert.equal(db.store.get(`BillingProviderOrder/razorpay_${checkout.order_id}`).kind, "setup");
  assert.equal(db.store.get(`BillingProviderOrder/razorpay_${checkout.order_id}`).reference, reference);
  const orderCall = rp.calls.find((c) => c.method === "POST" && c.path === "/orders");
  assert.deepEqual(orderCall.body.token, { max_amount: 1500000, expire_at: Math.floor((T0 + 10 * 365 * core.DAY) / 1000), frequency: "as_presented" });

  const paid = rp.payCheckout(checkout.order_id);
  await assert.rejects(svc.completePaymentMethodSetup("agency_A", { ...paid, razorpay_signature: "ab".repeat(32) }), (e) => e.code === "permission-denied");
  await assert.rejects(svc.completePaymentMethodSetup("agency_A", { razorpay_order_id: checkout.order_id }), /required/);
  const { paymentMethod: pm } = await svc.completePaymentMethodSetup("agency_A", paid);
  assert.deepEqual([pm.provider, pm.method, pm.brand, pm.last4, pm.status, pm.is_default, pm.max_amount_minor], ["razorpay", "card", "visa", "1111", "active", true, 1500000]);
  assert.equal(pm.email, undefined, "contact details stay on the server");
  const fresh = await svc.getAccount("agency_A");
  assert.equal(fresh.default_payment_method_id, pm.id);
  assert.equal(fresh.provider_customers.razorpay, checkout.customer_id);
  const refunds = rp.calls.filter((c) => c.path === `/payments/${paid.razorpay_payment_id}/refund`);
  assert.equal(refunds.length, 1);
  assert.equal(refunds[0].body.amount, 100);
  assert.equal(refunds[0].headers["X-Refund-Idempotency"], `setup_${checkout.order_id}`);

  const again = await svc.completePaymentMethodSetup("agency_A", paid);
  assert.equal(again.paymentMethod.id, pm.id);
  assert.equal(rp.calls.filter((c) => c.path === `/payments/${paid.razorpay_payment_id}/refund`).length, 1, "no second refund");
  await assert.rejects(svc.completePaymentMethodSetup("sub_s1", paid), /not found/, "another account cannot complete it");

  const summary = await svc.summaryOf(fresh);
  assert.deepEqual(summary.provider, { name: "razorpay", keyId: rp.keyId, currency: "INR", live: false, mode: "test", configured: true, warning: null });
  assert.deepEqual([summary.currency, summary.price_cents], ["INR", 1200000], "price from BillingConfig/prices");
});

test("setup finished by the webhook when the browser never came back; the browser's later call returns the same method", async () => {
  const ctx = setupRp();
  const { checkout } = await ctx.svc.startPaymentMethodSetup("agency_A", { method: "card" });
  const paid = ctx.rp.payCheckout(checkout.order_id);
  const res = await ctx.hook(ctx.rp.event("payment.captured", { payment: ctx.rp.state.payments.get(paid.razorpay_payment_id) }));
  assert.equal(res.status, 200);
  assert.equal(res.body.results[0].applied, "setup_completed");
  const pmId = (await ctx.svc.getAccount("agency_A")).default_payment_method_id;
  assert.match(pmId, /^razorpay_token_/);
  assert.equal((await ctx.svc.completePaymentMethodSetup("agency_A", paid)).paymentMethod.id, pmId);
  assert.equal(ctx.rp.calls.filter((c) => c.path.endsWith("/refund")).length, 1);
});

// ------------------------------------------------------- async renewals ----
test("renewal debits asynchronously: pending until the webhook, paid exactly once; duplicate and out-of-order webhooks are no-ops", async () => {
  const ctx = setupRp();
  const { svc, rp, clock, db } = ctx;
  await addMandate(ctx);
  await svc.startTrial("agency_A", { planId: "starter" });
  clock.t += 15 * core.DAY;
  const renewAt = clock.t;
  const r = await svc.renew("agency_A", clock.t);
  assert.equal(r.result, "pending");
  let [inv] = await invoices(svc);
  assert.deepEqual([inv.status, inv.total_minor, inv.currency, inv.attempt_key], ["pending", 800000, "inr", `${inv.id}_a1`]);
  assert.match(inv.provider_order_id, /^order_/);
  assert.match(inv.provider_charge_id, /^pay_/);
  assert.equal((await svc.getAccount("agency_A")).status, "trialing", "access continues while the debit is pending");
  assert.equal(rp.count("POST", "/payments/create/recurring"), 1);

  // Re-runs while pending never charge again (in flight, then re-checked with the same key).
  await svc.tick(clock.t);
  clock.t += 60 * 60 * 1000;
  assert.equal((await svc.renew("agency_A", clock.t)).result, "pending");
  assert.equal(rp.count("POST", "/payments/create/recurring"), 1);

  const captured = rp.settle(inv.provider_charge_id, "captured");
  const first = await ctx.hook(captured, { eventId: "evt_cap_1" });
  assert.equal(first.status, 200);
  [inv] = await invoices(svc);
  assert.equal(inv.status, "paid");
  let acc = await svc.getAccount("agency_A");
  assert.equal(acc.status, "active");
  assert.equal(acc.current_period_start, renewAt);
  assert.equal(acc.current_period_end, core.addPeriod(renewAt, "monthly"));

  assert.deepEqual((await ctx.hook(captured, { eventId: "evt_cap_1" })).body, { ok: true, duplicate: true }, "redelivery of the same event");
  const orderPaid = rp.event("order.paid", { payment: rp.state.payments.get(inv.provider_charge_id), order: rp.state.orders.get(inv.provider_order_id) });
  assert.equal((await ctx.hook(orderPaid)).body.results[0].already, "paid", "order.paid for the same payment");
  const lateFailure = rp.event("payment.failed", { payment: { ...rp.state.payments.get(inv.provider_charge_id), status: "failed", error_reason: "payment_failed", error_description: "Payment failed" } });
  await ctx.hook(lateFailure);
  acc = await svc.getAccount("agency_A");
  assert.equal(acc.status, "active", "a failure event after the capture does not un-pay");
  assert.equal((await invoices(svc))[0].status, "paid");
  assert.equal(events(db, "invoice.paid"), 1);
});

test("an async failure (confirmed by fetch-latest) goes to dunning; the retry is a new attempt with a new key", async () => {
  const ctx = setupRp();
  const { svc, rp, clock } = ctx;
  await addMandate(ctx);
  await svc.startTrial("agency_A", { planId: "starter" });
  clock.t += 15 * core.DAY;
  await svc.renew("agency_A", clock.t);
  let [inv] = await invoices(svc);
  const failed = rp.settle(inv.provider_charge_id, "failed", { reason: "insufficient_funds", description: "Insufficient balance" });
  assert.equal((await ctx.hook(failed)).status, 200);
  const acc = await svc.getAccount("agency_A");
  assert.deepEqual([acc.status, acc.attempt_count, acc.last_failure.code], ["past_due", 1, "insufficient_funds"]);
  assert.equal(acc.next_retry_at, clock.t + 3 * core.DAY);
  [inv] = await invoices(svc);
  assert.deepEqual([inv.status, inv.attempt_status], ["open", "failed"]);
  await ctx.hook(failed); // a second delivery under a new event id
  assert.equal((await svc.getAccount("agency_A")).attempt_count, 1, "the same failure is counted once");

  clock.t = acc.next_retry_at;
  assert.equal((await svc.renew("agency_A", clock.t)).result, "pending");
  [inv] = await invoices(svc);
  assert.equal(inv.attempt_key, `${inv.id}_a2`);
  assert.equal(rp.count("POST", "/payments/create/recurring"), 2);
  await ctx.hook(rp.settle(inv.provider_charge_id, "captured"));
  const paid = await svc.getAccount("agency_A");
  assert.deepEqual([paid.status, paid.attempt_count, paid.past_due_since], ["active", 0, null]);
});

test("INR 15,000 rule: a renewal above the limit asks the customer (requires_action + Checkout), then invoice_pay_* settles it", async () => {
  const ctx = setupRp();
  const { svc, rp, clock } = ctx;
  await addMandate(ctx);
  await svc.startTrial("agency_A", { planId: "agency_pro" });
  clock.t += 15 * core.DAY;
  const r = await svc.renew("agency_A", clock.t);
  assert.deepEqual([r.result, r.requires_action], ["past_due", true]);
  assert.equal(rp.count("POST", "/payments/create/recurring"), 0, "never debited off-session");
  let [inv] = await invoices(svc);
  assert.deepEqual([inv.status, inv.total_minor, inv.failure_code], ["requires_action", 2000000, "authentication_required"]);
  assert.equal(inv.checkout.amount, 2000000);
  assert.equal((await svc.getAccount("agency_A")).last_failure.code, "authentication_required");

  await assert.rejects(svc.startInvoicePayment("sub_s1", inv.id), /not found/, "only the invoice's own account");
  const { checkout } = await svc.startInvoicePayment("agency_A", inv.id);
  assert.equal(checkout.order_id, inv.checkout.order_id, "the open Checkout is reused");
  const paid = rp.payCheckout(checkout.order_id);
  await assert.rejects(svc.completeInvoicePayment("agency_A", { ...paid, razorpay_signature: "00".repeat(32) }), (e) => e.code === "permission-denied");
  const done = await svc.completeInvoicePayment("agency_A", paid);
  assert.equal(done.status, "succeeded");
  assert.equal(done.invoice.status, "paid");
  const acc = await svc.getAccount("agency_A");
  assert.deepEqual([acc.status, acc.attempt_count], ["active", 0]);
  assert.equal(acc.current_period_end, core.addPeriod(clock.t, "monthly"));
  const again = await ctx.hook(rp.event("payment.captured", { payment: rp.state.payments.get(paid.razorpay_payment_id) }));
  assert.equal(again.body.results[0].already, "paid");
  assert.equal((await svc.getAccount("agency_A")).current_period_end, acc.current_period_end);
});

// --------------------------------------------------------- idempotency ----
test("the same tick twice, or two ticks at once, charge once (mock: synchronous)", async () => {
  const { svc, clock, charges } = setupMock();
  await svc.addPaymentMethod("agency_A", GOOD);
  await svc.subscribe("agency_A", { planId: "starter", interval: "monthly" });
  assert.equal(charges.length, 1);
  clock.t += 31 * core.DAY;
  const [a, b] = await Promise.all([svc.tick(clock.t), svc.tick(clock.t)]);
  assert.equal(a.results.length + b.results.length, 1, "one of the overlapping runs renews, the other finds it busy or done");
  await svc.tick(clock.t);
  assert.equal(charges.length, 2);
  assert.equal((await invoices(svc)).filter((i) => i.type === "subscription" && i.status === "paid").length, 2);
});

test("two overlapping ticks charge once (Razorpay: async)", async () => {
  const ctx = setupRp();
  await addMandate(ctx);
  await ctx.svc.startTrial("agency_A", { planId: "starter" });
  ctx.clock.t += 15 * core.DAY;
  await Promise.all([ctx.svc.tick(ctx.clock.t), ctx.svc.tick(ctx.clock.t), ctx.svc.renew("agency_A", ctx.clock.t)]);
  assert.equal(ctx.rp.count("POST", "/payments/create/recurring"), 1);
  assert.equal((await invoices(ctx.svc)).length, 1);
});

test("a crash between the provider charge and the invoice write never charges twice (Razorpay and mock)", async () => {
  let crashed = false;
  const crashOnce = (p) => ({
    ...p,
    async chargeOffSession(args) {
      const r = await p.chargeOffSession(args);
      if (!crashed) { crashed = true; throw new Error("instance terminated"); }
      return r;
    },
  });
  const ctx = setupRp({ wrap: crashOnce });
  await addMandate(ctx);
  await ctx.svc.startTrial("agency_A", { planId: "starter" });
  ctx.clock.t += 15 * core.DAY;
  await assert.rejects(ctx.svc.renew("agency_A", ctx.clock.t), /instance terminated/);
  let [inv] = await invoices(ctx.svc);
  assert.equal(inv.status, "pending");
  assert.match(inv.provider_order_id, /^order_/, "the order was recorded before the payment was created");
  assert.equal(ctx.rp.count("POST", "/payments/create/recurring"), 1);
  ctx.clock.t += 5 * 60 * 1000; // the interrupted attempt is now stale: the next run re-drives it with the same key
  assert.equal((await ctx.svc.renew("agency_A", ctx.clock.t)).result, "pending");
  assert.equal(ctx.rp.count("POST", "/payments/create/recurring"), 1, "the existing payment is found, not created again");
  [inv] = await invoices(ctx.svc);
  await ctx.hook(ctx.rp.settle(inv.provider_charge_id, "captured"));
  assert.equal((await ctx.svc.getAccount("agency_A")).status, "active");

  crashed = false;
  const m = countingMock();
  const m2 = setupMock({ provider: crashOnce(m.provider) });
  await m2.svc.addPaymentMethod("agency_A", GOOD);
  await m2.svc.startTrial("agency_A", { planId: "starter" });
  m2.clock.t += 15 * core.DAY;
  await assert.rejects(m2.svc.renew("agency_A", m2.clock.t), /instance terminated/);
  m2.clock.t += 5 * 60 * 1000;
  assert.equal((await m2.svc.renew("agency_A", m2.clock.t)).result, "paid");
  assert.equal(m.charges.length, 1, "the mock was charged once; the retry replays its answer");
  assert.equal((await m2.svc.getAccount("agency_A")).status, "active");
});

test("subscribe with Razorpay is paid on-session; a double click gets the same Checkout; the plan applies only when paid", async () => {
  const ctx = setupRp();
  const { svc, rp } = ctx;
  await addMandate(ctx);
  const a = await svc.subscribe("agency_A", { planId: "starter", interval: "monthly" });
  assert.equal(a.requires_action, true);
  assert.equal(a.checkout.amount, 800000);
  assert.equal((await svc.getAccount("agency_A")).status, "incomplete", "nothing changes before the payment");
  const b = await svc.subscribe("agency_A", { planId: "starter", interval: "monthly" });
  assert.equal(b.checkout.order_id, a.checkout.order_id);
  assert.equal(rp.calls.filter((c) => c.method === "POST" && c.path === "/orders" && c.body.amount === 800000).length, 1);
  const done = await svc.completeInvoicePayment("agency_A", rp.payCheckout(a.checkout.order_id, { method: "upi" }));
  assert.equal(done.status, "succeeded");
  const acc = await svc.getAccount("agency_A");
  assert.deepEqual([acc.status, acc.plan_id], ["active", "starter"]);
});

// -------------------------------------------------------------- wallet ----
test("top-ups: amount_minor checked against the INR limits; credited once (checkout + webhook); refunds debit the wallet once", async () => {
  const ctx = setupRp();
  const { svc, rp, provider, db } = ctx;
  await svc.ensureAccount("agency_A");
  await assert.rejects(svc.startTopUp("agency_A", { amountMinor: 100 }), /between ₹500 and ₹15,000/);
  await assert.rejects(svc.startTopUp("agency_A", { amountMinor: 12.5 }), /whole number/);
  const { checkout, invoice_id: invId } = await svc.startTopUp("agency_A", { amountMinor: 200000 });
  assert.deepEqual([checkout.amount, checkout.currency], [200000, "INR"]);
  const paid = rp.payCheckout(checkout.order_id, { method: "upi" });
  const done = await svc.completeTopUp("agency_A", paid);
  assert.equal(done.status, "succeeded");
  assert.equal(done.wallet.balance_micros, 200000 * MICROS);
  assert.equal(done.wallet.currency, "INR");
  assert.equal((await svc.completeTopUp("agency_A", paid)).wallet.balance_micros, 200000 * MICROS, "completing twice credits once");
  await ctx.hook(rp.event("payment.captured", { payment: rp.state.payments.get(paid.razorpay_payment_id) }));
  assert.equal((await svc.getAccount("agency_A")).wallet.balance_micros, 200000 * MICROS, "the webhook after the checkout credits nothing");
  assert.equal([...db.store.keys()].filter((k) => k.startsWith("WalletTransaction/")).length, 1);

  // A refund made in the Razorpay dashboard arrives as webhooks.
  const r = await provider.refund({ paymentId: paid.razorpay_payment_id, amountMinor: 50000, idempotencyKey: "dashboard_refund_1" });
  const refundEvt = () => rp.event("refund.processed", { refund: rp.state.refunds.get(r.refundId), payment: rp.state.payments.get(paid.razorpay_payment_id) });
  await ctx.hook(refundEvt());
  await ctx.hook(refundEvt());
  assert.equal((await svc.getAccount("agency_A")).wallet.balance_micros, 150000 * MICROS);
  const inv = db.store.get(`BillingInvoice/${invId}`);
  assert.deepEqual([inv.status, inv.refunded_cents], ["partially_refunded", 50000]);
  await ctx.hook(rp.event("refund.failed", { refund: { ...rp.state.refunds.get(r.refundId), status: "failed" }, payment: rp.state.payments.get(paid.razorpay_payment_id) }));
  assert.equal((await svc.getAccount("agency_A")).wallet.balance_micros, 200000 * MICROS, "a failed refund puts the money back");

  // Admin refund: only what is still in the wallet; one object to the provider with an idempotency key.
  await svc.adjustWallet("agency_A", { amountMicros: -180000 * MICROS });
  await assert.rejects(svc.refundSubscription(invId, { amountCents: 50000 }), /holds only ₹200/);
  const ok = await svc.refundSubscription(invId, { amountCents: 20000 });
  assert.equal(ok.refunded_cents, 20000);
  assert.equal(rp.calls.at(-1).headers["X-Refund-Idempotency"], `rf_${invId}_2`);
  assert.equal((await svc.getAccount("agency_A")).wallet.balance_micros, 0);
  await ctx.hook(rp.event("refund.processed", { refund: rp.state.refunds.get(ok.refund_id), payment: rp.state.payments.get(paid.razorpay_payment_id) }));
  assert.equal((await svc.getAccount("agency_A")).wallet.balance_micros, 0, "the webhook for an admin refund debits nothing more");
});

test("parallel manual top-ups: each charged once and each credited (no lost update)", async () => {
  const { svc, charges } = setupMock();
  await svc.addPaymentMethod("agency_A", GOOD);
  const results = await Promise.all([1000, 2000, 3000, 4000].map((c) => svc.topUp("agency_A", { amountCents: c })));
  assert.ok(results.every((r) => r.ok));
  assert.equal(charges.length, 4);
  assert.equal((await svc.getAccount("agency_A")).wallet.balance_micros, 10000 * MICROS);
});

test("auto-recharge is single-flight: concurrent low-balance events start exactly one recharge (mock and Razorpay)", async () => {
  const { svc, charges } = setupMock();
  await svc.addPaymentMethod("agency_A", GOOD);
  await svc.setAutoRecharge("agency_A", { enabled: true, threshold_cents: 1000, amount_cents: 2500 });
  const before = charges.length;
  const out = await Promise.all(Array.from({ length: 6 }, () => svc.maybeAutoRecharge("agency_A")));
  assert.equal(out.filter((r) => r?.recharged).length, 1);
  assert.equal(charges.length - before, 1);
  assert.equal((await svc.getAccount("agency_A")).wallet.balance_micros, 2500 * MICROS);

  const ctx = setupRp();
  await addMandate(ctx);
  await ctx.svc.setAutoRecharge("agency_A", { enabled: true, threshold_cents: 50000, amount_cents: 100000 });
  await assert.rejects(ctx.svc.setAutoRecharge("agency_A", { enabled: true, threshold_cents: 50000, amount_cents: 1500001 }), /between ₹500 and ₹15,000|at most ₹15,000/);
  const rr = await Promise.all(Array.from({ length: 6 }, () => ctx.svc.maybeAutoRecharge("agency_A")));
  assert.equal(rr.filter((r) => r?.pending).length, 1);
  assert.equal(ctx.rp.count("POST", "/payments/create/recurring"), 1);
  assert.equal(await ctx.svc.maybeAutoRecharge("agency_A"), null, "a pending debit blocks the next one");
  const acc = await ctx.svc.getAccount("agency_A");
  const inv = ctx.db.store.get(`BillingInvoice/${acc.auto_recharge_state.pending_invoice}`);
  await ctx.hook(ctx.rp.settle(inv.provider_charge_id, "captured"));
  const after = await ctx.svc.getAccount("agency_A");
  assert.equal(after.wallet.balance_micros, 100000 * MICROS);
  assert.equal(after.auto_recharge_state.pending_invoice, null);
});

test("auto-recharge failures back off and switch it off after 4 in a row", async () => {
  const { svc, clock } = setupMock();
  await svc.addPaymentMethod("agency_A", { ...GOOD, number: "4000000000000341" }); // saves, every charge fails
  await svc.setAutoRecharge("agency_A", { enabled: true, threshold_cents: 1000, amount_cents: 2500 });
  const waits = [10 * 60 * 1000, 60 * 60 * 1000, 6 * 60 * 60 * 1000];
  for (let i = 0; i < 4; i++) {
    const r = await svc.maybeAutoRecharge("agency_A");
    assert.equal(r.recharged, false);
    assert.equal(await svc.maybeAutoRecharge("agency_A"), null, "backing off");
    clock.t += (waits[i] || 0) + 1;
  }
  const acc = await svc.getAccount("agency_A");
  assert.equal(acc.wallet.auto_recharge.enabled, false);
  assert.equal(svc.summarize(acc).wallet.auto_recharge.failures, 4);
  assert.match(svc.summarize(acc).wallet.auto_recharge.last_error, /declined/);
});

test("a usage debit during a renewal is not lost (no whole-document save after the provider call)", async () => {
  let release;
  let entered;
  const reached = new Promise((r) => { entered = r; });
  const gate = new Promise((r) => { release = r; });
  const slow = fromLegacy({ ...mock, charge: async (a) => { if (a.amount === 9700) { entered(); await gate; } return mock.charge(a); } }, { name: "mock" });
  const { svc, clock } = setupMock({ provider: slow });
  await svc.addPaymentMethod("agency_A", GOOD);
  await svc.startTrial("agency_A", { planId: "starter" });
  await svc.adjustWallet("agency_A", { amountMicros: 10 * core.MICROS_PER_USD });
  clock.t += 15 * core.DAY;
  const renewal = svc.renew("agency_A", clock.t);
  await reached;
  const u = await svc.recordUsage({ accountId: "s1", category: "email", units: 2, ref: "EM_during_renewal", account: "platform" });
  assert.equal(u.charged_micros, 1350);
  release();
  assert.equal((await renewal).result, "paid");
  const acc = await svc.getAccount("agency_A");
  assert.equal(acc.status, "active");
  assert.equal(acc.wallet.balance_micros, 10 * core.MICROS_PER_USD - 1350, "the debit made during the charge is still there");
});

// ---------------------------------------------------- disputes, tokens ----
test("dispute webhooks suspend the account once and record the outcome; token revocation stops automatic debits", async () => {
  const ctx = setupRp();
  const { svc, rp, db, clock } = ctx;
  const { paymentMethod } = await addMandate(ctx);
  await svc.startTrial("agency_A", { planId: "starter" });
  const { checkout } = await svc.startTopUp("agency_A", { amountMinor: 100000 });
  const paid = rp.payCheckout(checkout.order_id);
  await svc.completeTopUp("agency_A", paid);
  const dispute = (event, status) => rp.event(event, {
    payment: rp.state.payments.get(paid.razorpay_payment_id),
    dispute: { entity: "dispute", id: "disp_Esz7KAitoYM7PJ", payment_id: paid.razorpay_payment_id, amount: 100000, currency: "INR", amount_deducted: 0, reason_code: "fraud", respond_by: 1, status, phase: "chargeback", created_at: 1, evidence: {} },
  });
  await ctx.hook(dispute("payment.dispute.created", "open"));
  await ctx.hook(dispute("payment.dispute.action_required", "open"));
  let acc = await svc.getAccount("agency_A");
  assert.deepEqual([acc.status, acc.previous_status], ["suspended", "trialing"]);
  assert.equal(db.store.get("BillingDispute/razorpay_disp_Esz7KAitoYM7PJ").status, "under_review");
  assert.equal([...db.store.keys()].filter((k) => k.startsWith("BillingDispute/")).length, 1);
  await ctx.hook(dispute("payment.dispute.won", "won"));
  assert.equal(db.store.get("BillingDispute/razorpay_disp_Esz7KAitoYM7PJ").status, "won");
  await svc.resumeSubscription("agency_A", { admin: true });

  const token = rp.state.tokens.get(paymentMethod.id.replace("razorpay_", ""));
  await ctx.hook(rp.event("token.cancelled", { token: { ...token, recurring_details: { status: "cancelled", failure_reason: null } } }));
  assert.equal(db.store.get(`BillingPaymentMethod/${paymentMethod.id}`).status, "inactive");
  await ctx.hook(rp.event("token.confirmed", { token }));
  assert.equal(db.store.get(`BillingPaymentMethod/${paymentMethod.id}`).status, "inactive", "a late confirmation never revives a cancelled mandate");
  clock.t += 15 * core.DAY;
  const r = await svc.renew("agency_A", clock.t);
  assert.deepEqual([r.result, r.failure.code], ["past_due", "payment_method_inactive"]);
  assert.equal(rp.count("POST", "/payments/create/recurring"), 0);
});

// ---------------------------------------------------------- webhook HTTP ----
test("webhook endpoint: 400 on a bad signature, 503 when not configured, stored once without personal data, retried after a failure", async () => {
  const ctx = setupRp();
  const { rp, db, svc, provider } = ctx;
  const body = rp.event("payment.captured", { payment: { id: "pay_x", order_id: "order_unknown", amount: 100, currency: "INR", status: "captured", email: "secret.person@example.com", contact: "+919999999999", notes: {} } });
  const { rawBody, headers } = rp.signed(body, { eventId: "evt_A" });
  const bad = await handleRazorpayWebhook({ rawBody, headers: { ...headers, "x-razorpay-signature": "ab".repeat(32) }, provider, svc, db, logger: quiet });
  assert.equal(bad.status, 400);
  assert.equal(db.store.has("BillingWebhookEvent/razorpay_evt_A"), false);
  const noSecret = createRazorpayProvider({ keyId: rp.keyId, keySecret: rp.keySecret, client: {} });
  assert.equal((await handleRazorpayWebhook({ rawBody, headers, provider: noSecret, svc, db, logger: quiet })).status, 503);
  assert.equal((await handleRazorpayWebhook({ rawBody, headers, provider: { name: "mock" }, svc, db, logger: quiet })).status, 503);

  const ok = await handleRazorpayWebhook({ rawBody, headers, provider, svc, db, logger: quiet });
  assert.equal(ok.status, 200);
  assert.equal(ok.body.results[0].ignored, "unknown_order");
  const stored = db.store.get("BillingWebhookEvent/razorpay_evt_A");
  assert.equal(stored.status, "processed");
  assert.equal(JSON.stringify(stored).includes("secret.person"), false);
  assert.equal(JSON.stringify(stored).includes("9999999999"), false);

  let fail = true;
  const flaky = { ...svc, processProviderEvent: async (e) => { if (fail) { fail = false; throw new Error("Firestore unavailable"); } return svc.processProviderEvent(e); } };
  const b2 = rp.signed(body, { eventId: "evt_B" });
  assert.equal((await handleRazorpayWebhook({ ...b2, provider, svc: flaky, db, logger: quiet })).status, 500);
  assert.equal(db.store.get("BillingWebhookEvent/razorpay_evt_B").status, "failed");
  assert.equal((await handleRazorpayWebhook({ ...b2, provider, svc: flaky, db, logger: quiet })).status, 200, "Razorpay's retry is processed");
  assert.equal(db.store.get("BillingWebhookEvent/razorpay_evt_B").attempts, 2);
});

test("webhooks resolve invoices only through the stored order id, never through client-editable notes", async () => {
  const ctx = setupRp();
  const { svc, rp } = ctx;
  await svc.ensureAccount("agency_A");
  const victim = await svc.startTopUp("agency_A", { amountMinor: 1000000 });
  const { checkout } = await svc.startTopUp("agency_A", { amountMinor: 50000 });
  // The customer edits the Checkout notes to point at the bigger invoice, then pays the small order.
  const paid = rp.payCheckout(checkout.order_id);
  rp.state.payments.get(paid.razorpay_payment_id).notes = { reference: victim.invoice_id };
  const res = await ctx.hook(rp.event("payment.captured", { payment: rp.state.payments.get(paid.razorpay_payment_id) }));
  assert.equal(res.status, 200);
  const acc = await svc.getAccount("agency_A");
  assert.equal(acc.wallet.balance_micros, 50000 * MICROS, "credited what was paid, to the invoice that was paid");
  assert.equal(ctx.db.store.get(`BillingInvoice/${victim.invoice_id}`).status, "requires_action");
});

// ------------------------------------------------------- tick, fail closed ----
test("billingTick pages through every due account (no 500 cap) and resumes from a cursor", async () => {
  const { svc, db, clock } = setupMock();
  const N = 130;
  for (let i = 0; i < N; i++) {
    const id = `X${String(i).padStart(3, "0")}`;
    db.store.set(`BillingAccount/agency_${id}`, {
      scope: "agency", owner_id: id, agency_id: id, currency: "usd", customer_id: `cus_${id}`, plan_kind: "platform", plan_id: "starter", interval: "monthly",
      status: "active", current_period_start: T0 - 31 * core.DAY, current_period_end: T0 - 1, cancel_at_period_end: false, addons: {}, credit_cents: 0,
      default_payment_method_id: `pm_${id}`, attempt_count: 0, wallet: { balance_micros: 0, auto_recharge: { enabled: false }, block_on_empty: false },
    });
    db.store.set(`BillingPaymentMethod/pm_${id}`, { account_key: `agency_${id}`, provider: "mock", provider_id: `pm_mock_${id}`, brand: "visa", last4: "4242", behavior: "ok", is_default: true });
  }
  const stopped = await svc.tick(clock.t, { deadline: Date.now() - 1 });
  assert.deepEqual([stopped.complete, stopped.checked, stopped.cursor], [false, 0, { status: "active", after: null }]);
  let out = await svc.tick(clock.t, { pageSize: 25, cursor: stopped.cursor });
  assert.equal(out.complete, true);
  assert.equal(out.results.filter((r) => r.result === "paid").length, N);
  out = await svc.tick(clock.t, { pageSize: 25 });
  assert.equal(out.results.length, 0, "nothing is renewed twice");
});

test("fail closed: an unavailable provider charges nothing and puts nobody into dunning", async () => {
  const provider = resolveProvider({ env: { BILLING_PROVIDER: "razorpay", RAZORPAY_KEY_ID: "rzp_test_abc" } }); // secret missing
  const db = makeDb(seed({ "BillingConfig/prices": INR_PRICES }));
  const svc = createBillingService({ db, provider, clock: () => T0 });
  db.store.set("BillingAccount/agency_A", {
    scope: "agency", owner_id: "A", agency_id: "A", currency: "inr", customer_id: null, plan_kind: "platform", plan_id: "starter", interval: "monthly",
    status: "active", current_period_start: T0 - 31 * core.DAY, current_period_end: T0 - 1, addons: {}, credit_cents: 0, default_payment_method_id: "razorpay_token_1",
    wallet: { balance_micros: 0, auto_recharge: { enabled: true, threshold_cents: 50000, amount_cents: 100000 }, block_on_empty: true },
  });
  db.store.set("BillingPaymentMethod/razorpay_token_1", { account_key: "agency_A", provider: "razorpay", provider_id: "token_1", status: "active", is_default: true });
  assert.deepEqual(await svc.renew("agency_A", T0), { skipped: "provider_unavailable" });
  const t = await svc.tick(T0);
  assert.equal(t.provider_unavailable, true);
  assert.equal((await svc.getAccount("agency_A")).status, "active");
  assert.equal(await svc.maybeAutoRecharge("agency_A"), null, "functions without the secret leave auto-recharge to the trigger");
  await assert.rejects(svc.subscribe("agency_A", { planId: "unlimited", interval: "monthly" }), (e) => e.code === "failed-precondition" && /unavailable/.test(e.message));
  await assert.rejects(svc.startTopUp("agency_A", { amountMinor: 100000 }), (e) => e.code === "failed-precondition");
  const s = await svc.summaryOf(await svc.getAccount("agency_A"));
  assert.deepEqual([s.provider.name, s.provider.live, s.provider.configured, s.provider.mode], ["razorpay", false, false, "unavailable"]);
  assert.match(s.provider.warning, /RAZORPAY_KEY_SECRET/);
  assert.equal([...db.store.keys()].filter((k) => k.startsWith("BillingInvoice/")).length, 0);
});

test("explicit mock in production takes published test cards only (no real card numbers reach the server)", async () => {
  const provider = resolveProvider({ env: { BILLING_PROVIDER: "mock", GCLOUD_PROJECT: "nirantarcrm" }, logger: quiet });
  const { svc } = setupMock({ provider });
  await assert.rejects(svc.addPaymentMethod("agency_A", { ...GOOD, number: "4111 1111 1111 1111" }), /only test card numbers/);
  assert.equal((await svc.addPaymentMethod("agency_A", GOOD)).last4, "4242");
});

// ------------------------------------------------------ currency, parity ----
test("INR prices come only from BillingConfig/prices: missing prices refuse clearly, nothing is charged at a guessed price", async () => {
  const ctx = setupRp({ prices: null });
  await addMandate(ctx);
  await ctx.svc.startTrial("agency_A", { planId: "starter" });
  await assert.rejects(ctx.svc.previewPlanChange("agency_A", { planId: "unlimited", interval: "monthly" }), (e) => e.code === "failed-precondition" && e.message === "Prices in INR are not set yet.");
  await assert.rejects(ctx.svc.startTopUp("agency_A", { amountMinor: 100000 }), /Wallet top-up limits in INR are not set yet/);
  ctx.clock.t += 15 * core.DAY;
  const t = await ctx.svc.tick(ctx.clock.t);
  assert.match(t.results[0].error, /Prices in INR are not set yet/);
  assert.equal(ctx.rp.count("POST", "/payments/create/recurring"), 0);
  assert.equal((await ctx.svc.getAccount("agency_A")).status, "trialing", "not pushed into dunning");
  const s = await ctx.svc.summaryOf(await ctx.svc.getAccount("agency_A"));
  assert.deepEqual([s.price_cents, s.currency], [null, "INR"]);
  const u = await ctx.svc.recordUsage({ accountId: "s1", category: "email", units: 1, ref: "EM_inr", account: "platform" });
  assert.deepEqual([u.billed, u.reason, u.charged_micros], [false, "no_rate", 0], "INR usage is billed only at an INR rate (still metered)");
});

test("switching production to Razorpay: mock-era USD accounts are never charged or dunned; a clean one moves to INR on setup", async () => {
  const ctx = setupRp();
  const { svc, db, rp } = ctx;
  const usd = (id, extra = {}) => ({
    scope: "agency", owner_id: id, agency_id: id, currency: "usd", customer_id: `cus_mock_${id}`, plan_kind: "platform", plan_id: "starter", interval: "monthly",
    status: "active", current_period_start: T0 - 31 * core.DAY, current_period_end: T0 - 1, addons: {}, credit_cents: 0, default_payment_method_id: `pm_${id}`,
    wallet: { balance_micros: 0, auto_recharge: { enabled: true, threshold_cents: 1000, amount_cents: 2500 }, block_on_empty: true }, ...extra,
  });
  db.store.set("Agency/B", { name: "Agency B" });
  db.store.set("BillingAccount/agency_A", usd("A"));
  db.store.set("BillingAccount/agency_B", usd("B", { wallet: { balance_micros: 5 * core.MICROS_PER_USD, auto_recharge: { enabled: false }, block_on_empty: true } }));
  db.store.set("BillingPaymentMethod/pm_A", { account_key: "agency_A", provider_id: "pm_mock_1", brand: "visa", last4: "4242", behavior: "ok", is_default: true });
  assert.deepEqual(await svc.renew("agency_A", T0), { skipped: "currency_unsupported" });
  assert.equal(await svc.maybeAutoRecharge("agency_A"), null);
  assert.equal((await svc.getAccount("agency_A")).status, "active", "not pushed into dunning by the provider switch");
  await assert.rejects(svc.subscribe("agency_A", { planId: "unlimited", interval: "monthly" }), /billed in USD, which razorpay cannot charge/);
  assert.equal(rp.calls.length, 0);
  await assert.rejects(svc.startPaymentMethodSetup("agency_B", { method: "card" }), /Contact support to move it to INR/);
  const { checkout } = await svc.startPaymentMethodSetup("agency_A", { method: "card" });
  assert.equal(checkout.currency, "INR");
  assert.equal((await svc.getAccount("agency_A")).currency, "inr", "an account with no balance and no real payments moves to INR");
});

test("USD / mock accounts are unchanged: code catalogue prices, synchronous charges, provider shown as not live", async () => {
  const { svc, charges } = setupMock();
  await svc.addPaymentMethod("agency_A", GOOD);
  const r = await svc.subscribe("agency_A", { planId: "starter", interval: "monthly" });
  assert.equal(r.ok, true);
  assert.deepEqual([r.invoice.total_cents, r.invoice.currency, r.invoice.status], [9700, "usd", "paid"]);
  assert.equal(charges[0].currency, "usd");
  assert.equal(r.account.price_cents, 9700);
  assert.deepEqual(r.account.provider, { name: "mock", keyId: null, currency: "USD", live: false, mode: "mock", configured: true, warning: null });
  await assert.rejects(svc.startPaymentMethodSetup("agency_A", {}), /card form/);
  await assert.rejects(svc.startTopUp("agency_A", { amountMinor: 1000 }), /saved card/);
  const t = await svc.topUp("agency_A", { amountCents: 2000 });
  assert.equal(t.balance_micros, 20000000);
  await assert.rejects(svc.topUp("agency_A", { amountCents: 100 }), /between \$5 and \$5,000/);
});
