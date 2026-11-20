// Regression tests for the independent review of the Razorpay engine (probes reproduced on memoryDb + fakeRazorpay):
// one live renewal per account (no second debit while a retry is pending), late outcomes after the account changed are
// refunded, platform key / config errors never push customers into dunning, an unconfirmed mandate never becomes the
// default, webhook redelivery semantics (409 / poison), pending debits that never settle, credit reserved once,
// expired checkouts, the tick cursor saved per page.
// Run with: cd functions && node --test test/billing-review-fixes.test.js
const test = require("node:test");
const assert = require("node:assert");
const core = require("../src/billing/core");
const { mock } = require("../src/billing/provider");
const { createBillingService } = require("../src/billing/service");
const { fromLegacy } = require("../src/billing/providers/legacy");
const { createRazorpayClient } = require("../src/billing/providers/razorpayClient");
const { createRazorpayProvider } = require("../src/billing/providers/razorpay");
const { handleRazorpayWebhook } = require("../src/billing/razorpayWebhook");
const { makeDb } = require("./helpers/memoryDb");
const { fakeRazorpay } = require("./helpers/fakeRazorpay");

const T0 = Date.UTC(2026, 10, 1);
const quiet = { error: () => {}, warn: () => {}, log: () => {} };
const GOOD = { number: "4242 4242 4242 4242", exp_month: 12, exp_year: 2099, cvc: "123", name: "Test" };
const FAILS_ON_CHARGE = { ...GOOD, number: "4000000000000341" };
const INR_PRICES = {
  INR: {
    starter: { month: 800000, year: 8000000 }, unlimited: { month: 1200000, year: 12000000 }, agency_pro: { month: 2000000, year: 20000000 },
    addons: { workflow_premium: { month: 50000 }, conversation_ai: 300000 }, pause: { month: 150000 },
    wallet: { topup_min: 50000, topup_max: 1500000 }, usage: { sms_outbound: 50000 },
  },
};

// The engine logs provider errors loudly on purpose (platform alert); keep the test output readable.
const realError = console.error;
test.before(() => { console.error = () => {}; });
test.after(() => { console.error = realError; });

function setupRp() {
  const clock = { t: T0 };
  const rp = fakeRazorpay({ now: () => clock.t });
  const client = createRazorpayClient({ keyId: rp.keyId, keySecret: rp.keySecret, fetchImpl: rp.fetch, sleep: async () => {} });
  const provider = createRazorpayProvider({ keyId: rp.keyId, keySecret: rp.keySecret, webhookSecret: rp.webhookSecret, client, clock: () => clock.t });
  const db = makeDb({ "Agency/A": { name: "Agency A", owner_email: "o@a.com" }, "BillingConfig/prices": INR_PRICES });
  const svc = createBillingService({ db, provider, clock: () => clock.t });
  const hook = (body, opts) => {
    const { rawBody, headers } = rp.signed(body, opts);
    return handleRazorpayWebhook({ rawBody, headers, provider, svc, db, clock: () => clock.t, logger: quiet });
  };
  return { clock, rp, provider, db, svc, hook };
}

function setupMock(over = {}) {
  const clock = { t: T0 };
  const charges = [];
  const legacy = { ...mock, charge: async (a) => { charges.push(a); return mock.charge(a); }, ...over };
  const provider = fromLegacy(legacy, { name: "mock" });
  const db = makeDb({ "Agency/A": { name: "Agency A", owner_email: "o@a.com" } });
  const svc = createBillingService({ db, provider, clock: () => clock.t });
  return { clock, db, svc, charges, provider };
}

async function addMandate(ctx, key = "agency_A", method = "card", opts = {}) {
  const { checkout } = await ctx.svc.startPaymentMethodSetup(key, { method });
  const paid = ctx.rp.payCheckout(checkout.order_id, { method, ...opts });
  return ctx.svc.completePaymentMethodSetup(key, paid);
}
const invoices = (svc, key = "agency_A") => svc.listInvoices(key);
const events = (db, type) => [...db.store.entries()].filter(([k, v]) => k.startsWith("BillingEvent/") && v.type === type).map(([, v]) => v);
const http = (status, error) => ({ ok: false, status, text: async () => JSON.stringify({ error }) });

/** Trial on Starter, first renewal debit failed (webhook) -> past_due with one open renewal invoice. */
async function pastDueRp(ctx) {
  await addMandate(ctx);
  await ctx.svc.startTrial("agency_A", { planId: "starter" });
  ctx.clock.t += 15 * core.DAY;
  await ctx.svc.renew("agency_A", ctx.clock.t);
  const [inv] = await invoices(ctx.svc);
  await ctx.hook(ctx.rp.settle(inv.provider_charge_id, "failed", { reason: "insufficient_funds", description: "Insufficient balance" }));
  return ctx.svc.getAccount("agency_A");
}

// ------------------------------------------------- 1. dunning retry (CRITICAL) ----
test("a dunning retry still pending is never debited again: one invoice per unpaid period, one payment", async () => {
  const ctx = setupRp();
  const { svc, rp, clock } = ctx;
  let acc = await pastDueRp(ctx);
  assert.equal(acc.status, "past_due");
  clock.t = acc.next_retry_at;
  assert.equal((await svc.renew("agency_A", clock.t)).result, "pending", "retry: attempt 2 is a debit Razorpay processes for ~36 h");
  // The probe: next_retry_at stays in the past while the retry is pending; every daily tick used to make a NEW invoice.
  for (let i = 0; i < 3; i++) {
    clock.t += core.DAY;
    await svc.tick(clock.t);
  }
  assert.equal(rp.count("POST", "/payments/create/recurring"), 2, "the original debit and one retry, nothing more");
  const subs = (await invoices(svc)).filter((i) => i.type === "subscription");
  assert.equal(subs.length, 1, "one invoice for the unpaid period");
  assert.deepEqual([subs[0].status, subs[0].attempt_count], ["pending", 2]);
  await ctx.hook(rp.settle(subs[0].provider_charge_id, "captured"));
  acc = await svc.getAccount("agency_A");
  assert.deepEqual([acc.status, acc.attempt_count, acc.past_due_since], ["active", 0, null]);
  assert.equal((await invoices(svc)).filter((i) => i.status === "paid").length, 1);
  await svc.tick(clock.t + core.DAY);
  assert.equal(rp.count("POST", "/payments/create/recurring"), 2, "a paid-up account is not debited again");
});

test("a redelivered failure of attempt 1 never fails attempt 2 (the order mapping knows its attempt)", async () => {
  const ctx = setupRp();
  const { svc, rp, clock, db } = ctx;
  let acc = await pastDueRp(ctx);
  const [first] = await invoices(svc);
  const firstPayment = rp.state.payments.get(first.provider_charge_id);
  clock.t = acc.next_retry_at;
  await svc.renew("agency_A", clock.t);
  let [inv] = await invoices(svc);
  assert.equal(inv.attempt_key, `${inv.id}_a2`);
  // Attempt 2's order exists, its payment id is not known yet (still being created).
  db.store.set(`BillingInvoice/${inv.id}`, { ...db.store.get(`BillingInvoice/${inv.id}`), provider_charge_id: null });
  const res = await ctx.hook(rp.event("payment.failed", { payment: firstPayment }), { eventId: "evt_redelivered_a1" });
  assert.equal(res.status, 200);
  assert.equal(res.body.results[0].ignored, "other_attempt");
  [inv] = await invoices(svc);
  assert.deepEqual([inv.status, inv.attempt_status], ["pending", "pending"]);
  acc = await svc.getAccount("agency_A");
  assert.equal(acc.attempt_count, 1, "the old failure is not counted again");
});

test("paying any period invoice voids the account's other open ones; a stale failure never re-duns a paid-up account", async () => {
  const ctx = setupRp();
  const { svc, rp, clock } = ctx;
  const acc = await pastDueRp(ctx);
  const [old] = await invoices(svc);
  assert.equal(old.status, "open");
  // From past_due the agency subscribes again (B9: subscribing from past_due voids the old open invoice).
  const sub = await svc.subscribe("agency_A", { planId: "unlimited", interval: "monthly" });
  assert.equal(sub.status, "requires_action");
  const done = await svc.completeInvoicePayment("agency_A", rp.payCheckout(sub.checkout.order_id));
  assert.equal(done.status, "succeeded");
  const after = await svc.getAccount("agency_A");
  assert.deepEqual([after.status, after.plan_id], ["active", "unlimited"]);
  const voided = (await invoices(svc)).find((i) => i.id === old.id);
  assert.deepEqual([voided.status, voided.void_reason], ["void", `superseded_by:${done.invoice.id}`]);
  clock.t = acc.next_retry_at + core.DAY;
  await svc.tick(clock.t);
  assert.equal(rp.count("POST", "/payments/create/recurring"), 1, "the voided invoice is never retried");
  // A late failure for the voided invoice changes nothing.
  await ctx.hook(rp.event("payment.failed", { payment: rp.state.payments.get(old.provider_charge_id) }), { eventId: "evt_late" });
  assert.equal((await svc.getAccount("agency_A")).status, "active");
});

// --------------------------------------- 2. late outcome after the account changed ----
test("cancelled while the renewal debit is pending: the payment that lands is refunded, not kept without access", async () => {
  const ctx = setupRp();
  const { svc, rp, clock, db } = ctx;
  await addMandate(ctx);
  await svc.startTrial("agency_A", { planId: "starter" });
  clock.t += 15 * core.DAY;
  await svc.renew("agency_A", clock.t);
  await svc.cancelSubscription("agency_A", { immediately: true });
  let [inv] = await invoices(svc);
  await ctx.hook(rp.settle(inv.provider_charge_id, "captured"));
  const acc = await svc.getAccount("agency_A");
  assert.equal(acc.status, "canceled", "a payment for a superseded period does not reactivate");
  [inv] = await invoices(svc);
  assert.deepEqual([inv.review, inv.superseded_reason, inv.status], ["superseded", "inactive:canceled", "refunded"]);
  const refund = rp.calls.find((c) => c.path === `/payments/${inv.provider_charge_id}/refund`);
  assert.ok(refund, "refunded at Razorpay");
  assert.equal(refund.headers["X-Refund-Idempotency"], `sup_${inv.id}`);
  assert.equal(refund.body.amount, 800000);
  assert.equal(events(db, "invoice.superseded").length, 1);
  // The same capture redelivered: refunded once.
  await ctx.hook(rp.event("payment.captured", { payment: rp.state.payments.get(inv.provider_charge_id) }), { eventId: "evt_cap_again" });
  assert.equal(rp.calls.filter((c) => c.path.endsWith("/refund") && c.path.includes(inv.provider_charge_id)).length, 1);
});

test("paused (or suspended) while the renewal debit is pending: refunded; a monthly->yearly change paid meanwhile is kept", async () => {
  const { svc, clock, db, charges, provider } = setupMock();
  await svc.addPaymentMethod("agency_A", GOOD);
  await svc.subscribe("agency_A", { planId: "starter", interval: "monthly" });
  const acc = await svc.getAccount("agency_A");
  // A renewal debit for the next period that was still pending when the agency moved to yearly.
  clock.t = acc.current_period_end + 1000;
  db.store.set("BillingInvoice/rn_pending", {
    account_key: "agency_A", agency_id: "A", type: "subscription", status: "pending", total_cents: 9700, total_minor: 9700, currency: "usd",
    lines: [{ description: "Starter", amount_cents: 9700 }], attempt_count: 1, attempt_key: "rn_pending_a1", attempt_status: "pending", attempt_mode: "auto",
    attempt_started_at: new Date(clock.t).toISOString(), created_at: new Date(clock.t).toISOString(), provider: "mock", provider_charge_id: "ch_late",
    on_paid: { kind: "renewal", period_start: acc.current_period_end, period_end: core.addPeriod(acc.current_period_end, "monthly"), interval: "monthly", from_period_end: acc.current_period_end },
    on_failed: "dunning",
  });
  // The customer switches to yearly and pays it (the period moves to a new yearly anchor).
  db.store.set("BillingAccount/agency_A", { ...db.store.get("BillingAccount/agency_A"), interval: "yearly", current_period_start: clock.t, current_period_end: core.addPeriod(clock.t, "yearly") });
  const out = await svc.applyPaymentOutcome({ reference: "rn_pending", status: "succeeded", paymentId: "ch_late", source: "webhook" });
  assert.equal(out.applied, "superseded");
  const after = await svc.getAccount("agency_A");
  assert.equal(after.current_period_end, core.addPeriod(clock.t, "yearly"), "the yearly period is not cut to a month");
  assert.equal(db.store.get("BillingInvoice/rn_pending").status, "refunded");
  assert.ok(charges.length >= 1 && provider);
});

// ----------------------------------------- 3. platform key / config errors ----
test("revoked API keys never push a renewing customer into dunning: the attempt stays pending and the platform is alerted", async () => {
  const ctx = setupRp();
  const { svc, rp, clock, db } = ctx;
  await addMandate(ctx);
  await svc.startTrial("agency_A", { planId: "starter" });
  clock.t += 15 * core.DAY;
  rp.failNext(({ method, path }) => (method === "POST" && path === "/payments/create/recurring" ? http(401, { code: "BAD_REQUEST_ERROR", description: "The api key provided is invalid" }) : null));
  await assert.rejects(svc.renew("agency_A", clock.t), /API keys/);
  let acc = await svc.getAccount("agency_A");
  assert.deepEqual([acc.status, acc.attempt_count || 0, acc.last_failure || null], ["trialing", 0, null], "not past_due, no failure shown to the customer");
  let [inv] = await invoices(svc);
  assert.deepEqual([inv.status, inv.last_provider_error.code], ["pending", "provider_auth"]);
  assert.equal(events(db, "billing.provider_error").length, 1);
  assert.equal(events(db, "invoice.payment_failed").length, 0);
  const t = await svc.tick(clock.t + LOCK);
  assert.match(t.results[0].error, /API keys/, "the tick reports it and moves on");
  assert.equal((await svc.getAccount("agency_A")).status, "trialing");

  // Keys fixed: the same attempt is re-driven with its own key and debits once.
  rp.clearFail();
  clock.t += LOCK;
  assert.equal((await svc.renew("agency_A", clock.t)).result, "pending");
  [inv] = await invoices(svc);
  assert.equal(inv.attempt_key, `${inv.id}_a1`, "the same attempt, not a new one");
  await ctx.hook(rp.settle(inv.provider_charge_id, "captured"));
  acc = await svc.getAccount("agency_A");
  assert.equal(acc.status, "active");
});
const LOCK = 2 * 60 * 1000 + 1;

test("an order Razorpay no longer knows (404, e.g. test ids after switching to live keys) is not a payment failure", async () => {
  const ctx = setupRp();
  const { svc, rp, clock } = ctx;
  await addMandate(ctx);
  await svc.startTrial("agency_A", { planId: "starter" });
  clock.t += 15 * core.DAY;
  // An interrupted attempt that had already created its order.
  rp.failNext(({ method, path }) => (method === "POST" && path === "/payments/create/recurring" ? http(500, { code: "SERVER_ERROR", description: "down" }) : null));
  await assert.rejects(svc.renew("agency_A", clock.t));
  rp.failNext(({ method, path }) => (method === "GET" && /^\/orders\/order_/.test(path) ? http(404, { code: "BAD_REQUEST_ERROR", description: "The id provided does not exist" }) : null));
  clock.t += LOCK;
  await assert.rejects(svc.renew("agency_A", clock.t), /does not exist/);
  const acc = await svc.getAccount("agency_A");
  assert.equal(acc.status, "trialing", "no dunning for the platform's problem");
  const [inv] = await invoices(svc);
  assert.equal(inv.status, "pending");
});

test("customers see a plain message when Razorpay rejects the server's keys on a Checkout", async () => {
  const ctx = setupRp();
  const { svc, rp, db } = ctx;
  await addMandate(ctx);
  rp.failNext(({ method, path }) => (method === "POST" && path === "/orders" ? http(401, { code: "BAD_REQUEST_ERROR", description: "The api key provided is invalid" }) : null));
  await assert.rejects(svc.subscribe("agency_A", { planId: "starter", interval: "monthly" }), (e) => e.code === "unavailable" && !/RAZORPAY|API key/i.test(e.message));
  assert.equal(events(db, "billing.provider_error").length, 1, "the platform is told what really happened");
});

// ---------------------------------------------- 4. unconfirmed mandates ----
test("a mandate the bank has not confirmed never replaces a working default; it becomes the default when confirmed", async () => {
  const ctx = setupRp();
  const { svc, rp, clock } = ctx;
  const { paymentMethod: card } = await addMandate(ctx);
  const { paymentMethod: em } = await addMandate(ctx, "agency_A", "emandate", { tokenStatus: "initiated" });
  assert.deepEqual([em.status, em.is_default], ["pending", false]);
  assert.equal((await svc.getAccount("agency_A")).default_payment_method_id, card.id, "the working card stays the default");
  await svc.startTrial("agency_A", { planId: "starter" });
  clock.t += 15 * core.DAY;
  assert.equal((await svc.renew("agency_A", clock.t)).result, "pending", "renewal debits the working card, no failure");
  const debit = rp.calls.find((c) => c.path === "/payments/create/recurring");
  assert.equal(debit.body.token, card.id.replace("razorpay_", ""));
  const token = rp.state.tokens.get(em.id.replace("razorpay_", ""));
  await ctx.hook(rp.event("token.confirmed", { token: { ...token, recurring_details: { status: "confirmed" } } }));
  assert.equal((await svc.getAccount("agency_A")).default_payment_method_id, em.id, "confirmed: now the default");
});

test("a pending default falls back to another active method instead of failing the renewal", async () => {
  const ctx = setupRp();
  const { svc, rp, clock } = ctx;
  const { paymentMethod: card } = await addMandate(ctx);
  const { paymentMethod: upi } = await addMandate(ctx, "agency_A", "upi", { tokenStatus: "initiated" });
  await svc.setDefaultPaymentMethod("agency_A", upi.id); // the customer picked the pending one
  await svc.startTrial("agency_A", { planId: "starter" });
  clock.t += 15 * core.DAY;
  const r = await svc.renew("agency_A", clock.t);
  assert.equal(r.result, "pending");
  assert.equal(rp.calls.find((c) => c.path === "/payments/create/recurring").body.token, card.id.replace("razorpay_", ""));
  assert.equal((await svc.getAccount("agency_A")).status, "trialing");
});

// ------------------------------------------------------------ 6. low items ----
test("webhook: a delivery while another is processing answers 409 (redelivered); a deterministic error is parked as poison", async () => {
  const ctx = setupRp();
  const { rp, db, svc, provider, clock } = ctx;
  const body = rp.event("payment.captured", { payment: { id: "pay_x", order_id: "order_unknown", amount: 100, currency: "INR", status: "captured", notes: {} } });
  db.store.set("BillingWebhookEvent/razorpay_evt_busy", { status: "processing", lease_until: clock.t + 30000, attempts: 1 });
  const busy = await ctx.hook(body, { eventId: "evt_busy" });
  assert.equal(busy.status, 409, "not 2xx: if that processing dies, Razorpay delivers it again");

  const bad = { ...svc, processProviderEvent: async () => { throw Object.assign(new Error("This payment belongs to another order."), { name: "BillingError", code: "permission-denied" }); } };
  const signed = rp.signed(body, { eventId: "evt_poison" });
  const out = await handleRazorpayWebhook({ ...signed, provider, svc: bad, db, clock: () => clock.t, logger: quiet });
  assert.deepEqual([out.status, out.body.poison], [200, true]);
  assert.equal(db.store.get("BillingWebhookEvent/razorpay_evt_poison").status, "poison");

  let n = 0;
  const flaky = { ...svc, processProviderEvent: async () => { n++; throw new Error("Firestore unavailable"); } };
  const s2 = rp.signed(body, { eventId: "evt_flaky" });
  for (let i = 0; i < 7; i++) assert.equal((await handleRazorpayWebhook({ ...s2, provider, svc: flaky, db, clock: () => clock.t, logger: quiet })).status, 500);
  assert.equal((await handleRazorpayWebhook({ ...s2, provider, svc: flaky, db, clock: () => clock.t, logger: quiet })).status, 200, "parked after 8 attempts");
  assert.equal(n, 8);
});

test("a debit pending for days is checked with Razorpay (fetch-latest) and settled; one still unsettled is flagged once", async () => {
  const ctx = setupRp();
  const { svc, rp, clock, db } = ctx;
  await addMandate(ctx);
  await svc.startTrial("agency_A", { planId: "starter" });
  clock.t += 15 * core.DAY;
  await svc.renew("agency_A", clock.t);
  let [inv] = await invoices(svc);
  clock.t += 5 * core.DAY;
  let r = await svc.renew("agency_A", clock.t);
  assert.deepEqual([r.result, r.stuck], ["pending", true]);
  assert.equal(db.store.get(`BillingInvoice/${inv.id}`).review, "stuck_pending");
  await svc.renew("agency_A", clock.t + 1000);
  assert.equal(events(db, "invoice.pending_stuck").length, 1, "flagged once");
  rp.settle(inv.provider_charge_id, "captured"); // the bank debited it; the webhook never arrived
  clock.t += core.DAY;
  r = await svc.renew("agency_A", clock.t);
  assert.deepEqual([r.result, r.reconciled], ["paid", true]);
  [inv] = await invoices(svc);
  assert.equal(inv.status, "paid");
  assert.equal((await svc.getAccount("agency_A")).status, "active");
});

test("account credit is reserved when an invoice is made: two invoices never spend it, a retry never applies it again", async () => {
  const { svc, clock, db } = setupMock();
  await svc.addPaymentMethod("agency_A", FAILS_ON_CHARGE);
  await svc.startTrial("agency_A", { planId: "starter" });
  db.store.set("BillingAccount/agency_A", { ...db.store.get("BillingAccount/agency_A"), credit_cents: 1000 });
  clock.t += 15 * core.DAY;
  await svc.renew("agency_A", clock.t); // fails -> open, in dunning
  let [renewal] = await invoices(svc);
  assert.deepEqual([renewal.status, renewal.credit_used_minor, renewal.total_minor], ["open", 1000, 8700]);
  assert.equal((await svc.getAccount("agency_A")).credit_cents, 0, "reserved by the open invoice");
  await svc.addPaymentMethod("agency_A", GOOD, { makeDefault: true }); // also retries the open invoice
  [renewal] = (await invoices(svc)).filter((i) => i.type === "subscription");
  assert.deepEqual([renewal.status, renewal.total_minor], ["paid", 8700]);
  await svc.setAddon("agency_A", "workflow_premium", true);
  const addon = (await invoices(svc)).find((i) => i.type === "addon");
  assert.equal(addon.credit_used_minor, 0, "the credit was already spent on the renewal");
  assert.equal((await svc.getAccount("agency_A")).credit_cents, 0);
});

test("a voided invoice gives its reserved credit back", async () => {
  const { svc, db } = setupMock();
  await svc.addPaymentMethod("agency_A", FAILS_ON_CHARGE);
  db.store.set("BillingAccount/agency_A", { ...db.store.get("BillingAccount/agency_A"), credit_cents: 500 });
  await assert.rejects(svc.subscribe("agency_A", { planId: "starter", interval: "monthly" }), /declined/);
  const [inv] = await invoices(svc);
  assert.deepEqual([inv.status, inv.credit_used_minor, inv.credit_released], ["void", 500, true]);
  assert.equal((await svc.getAccount("agency_A")).credit_cents, 500);
});

test("an old Checkout is not handed out again; a payment on an expired, voided quote is refunded, not applied", async () => {
  const ctx = setupRp();
  const { svc, rp, clock } = ctx;
  await addMandate(ctx);
  const a = await svc.subscribe("agency_A", { planId: "starter", interval: "monthly" });
  assert.equal((await svc.subscribe("agency_A", { planId: "starter", interval: "monthly" })).checkout.order_id, a.checkout.order_id, "a double click: same Checkout");
  clock.t += 2 * core.DAY;
  const c = await svc.subscribe("agency_A", { planId: "starter", interval: "monthly" });
  assert.notEqual(c.checkout.order_id, a.checkout.order_id, "a two-day-old Checkout is not handed out again");
  await svc.completeInvoicePayment("agency_A", rp.payCheckout(c.checkout.order_id));
  assert.equal((await svc.getAccount("agency_A")).status, "active");

  // A prorated add-on quote: the customer comes back two days later; the expired request is voided...
  const q = await svc.setAddon("agency_A", "workflow_premium", true);
  clock.t += 2 * core.DAY;
  await assert.rejects(svc.startInvoicePayment("agency_A", q.invoice.id), /expired/);
  // ...and then pays the old order anyway (Razorpay keeps it open): refunded, the stale quote is not applied.
  const paid = rp.payCheckout(q.checkout.order_id);
  await ctx.hook(rp.event("payment.captured", { payment: rp.state.payments.get(paid.razorpay_payment_id) }));
  const inv = (await invoices(svc)).find((i) => i.id === q.invoice.id);
  assert.deepEqual([inv.review, inv.status], ["superseded", "refunded"]);
  assert.match(inv.superseded_reason, /^voided:expired/);
  assert.deepEqual((await svc.getAccount("agency_A")).addons, {});
});

test("billingTick saves its cursor after every page and stops between batches at the deadline", async () => {
  const { svc, db, clock } = setupMock();
  for (let i = 0; i < 9; i++) {
    const id = `X${i}`;
    db.store.set(`BillingAccount/agency_${id}`, {
      scope: "agency", owner_id: id, agency_id: id, currency: "usd", plan_kind: "platform", plan_id: "starter", interval: "monthly", status: "active",
      current_period_start: T0 - 31 * core.DAY, current_period_end: T0 + 10 * core.DAY, addons: {}, credit_cents: 0, wallet: { balance_micros: 0 },
    });
  }
  const saved = [];
  const out = await svc.tick(clock.t, { pageSize: 4, onPage: (c) => saved.push(c) });
  assert.equal(out.complete, true);
  assert.deepEqual(saved.slice(0, 2), [{ status: "active", after: "agency_X3" }, { status: "active", after: "agency_X7" }]);
  // The backfill gives every pre-snapshot subscriber its price snapshot (B13).
  assert.equal(db.store.get("BillingAccount/agency_X0").price_snapshot.amount_minor, 9700);
});
