// Run with: cd functions && node --test test/payments-hardening.test.js
// Production-readiness of the sub-account Payments module (docs/billing/README.md B7, B14, B15, P5-1; audit 03 C2, C9,
// C11, C12, C15, C16), on memoryDb (real transaction semantics, ordered cursor queries).
const test = require("node:test");
const assert = require("node:assert");
const fs = require("node:fs");
const path = require("node:path");
const { mock } = require("../src/billing/provider");
const { createBillingService } = require("../src/billing/service");
const { createPaymentsService } = require("../src/billing/payments");
const { isTestPayment } = require("../src/billing/testMode");
const engine = require("../src/automation/engine");
const reg = require("../src/dataRights/collections");
const { makeDb, pauseAfterRead } = require("./helpers/memoryDb");

const GOOD = { number: "4242 4242 4242 4242", exp_month: 12, exp_year: 2099, cvc: "123", name: "Test" };
let run = 0;
/** The mock provider with its idempotency cache namespaced per test (ids repeat between tests). */
function testProvider() {
  const ns = `h${++run}`;
  return { ...mock, charge: (a) => mock.charge({ ...a, idempotencyKey: a.idempotencyKey ? `${ns}:${a.idempotencyKey}` : a.idempotencyKey }) };
}

/** Fake Stripe gateway (the methods payments.js calls). `sessions` holds what retrieve / expire see. */
function fakeGateway({ connectReady = true } = {}) {
  const calls = [];
  const sessions = new Map();
  let n = 0;
  const gw = {
    calls, sessions, configured: true, connectReady,
    invoicePayments: {}, // invoice id -> InvoicePayment[] (listInvoicePayments)
    failInvoicePayments: false,
    connectUrl: ({ state }) => `https://connect.stripe.com/oauth/authorize?state=${state}`,
    exchangeCode: async () => ({ account_id: "acct_123", livemode: true, scope: "read_write" }),
    retrieveAccount: async () => ({ charges_enabled: true, payouts_enabled: true, business_name: "Client One LLC" }),
    deauthorize: async (a) => { calls.push(["deauthorize", a]); return { ok: true }; },
    createCheckoutSession: async (acct, params) => {
      const id = `cs_test_${++n}`;
      const amount = params.line_items.reduce((s, li) => s + li.quantity * li.price_data.unit_amount, 0);
      sessions.set(id, { id, status: "open", url: `https://checkout.stripe.com/c/pay/${id}`, amount_total: amount, currency: params.line_items[0].price_data.currency, metadata: params.metadata });
      calls.push(["checkout", acct, params]);
      return { id, url: `https://checkout.stripe.com/c/pay/${id}` };
    },
    retrieveCheckoutSession: async (acct, id) => (sessions.has(id) ? { ...sessions.get(id) } : null),
    expireCheckoutSession: async (acct, id) => {
      calls.push(["expire", acct, id]);
      const s = sessions.get(id);
      if (!s || s.status !== "open") throw new Error(`Only Checkout Sessions with a status of open can be expired (${s?.status}).`);
      s.status = "expired";
      return { ...s };
    },
    listInvoicePayments: async (acct, invoiceId) => {
      calls.push(["invoice_payments", acct, invoiceId]);
      if (gw.failInvoicePayments) throw new Error("Stripe is unreachable");
      return gw.invoicePayments[invoiceId] || [];
    },
    createCoupon: async () => ({ id: "co_1" }),
    refund: async (acct, r) => { calls.push(["refund", acct, r]); return { ok: true, id: `re_${calls.length}` }; },
    setCancelAtPeriodEnd: async () => ({}),
    cancelSubscriptionNow: async () => ({}),
  };
  return gw;
}

function setup({ stripe = null, db = makeDb(), wallClock = undefined } = {}) {
  const clock = { t: Date.UTC(2026, 10, 1, 9) };
  const billing = createBillingService({ db, provider: mock, clock: () => clock.t });
  const sent = { email: [], sms: [] };
  const notify = { email: async (m) => { sent.email.push(m); }, sms: async (m) => { sent.sms.push(m); } };
  const pay = createPaymentsService({ db, provider: testProvider(), billing, clock: () => clock.t, stripe, notify, appUrl: () => "https://app.test", ...(wallClock ? { wallClock } : {}) });
  if (!db.store.has("SubAccount/s1")) {
    db.store.set("Agency/A", { name: "Agency A" });
    db.store.set("SubAccount/s1", { name: "Client One", agency_id: "A", email: "c@one.com" });
    db.store.set("Contact/c1", { sub_account_id: "s1", first_name: "Pat", last_name: "Lee", email: "pat@x.com", phone: "+15551234567" });
  }
  return { db, billing, pay, clock, sent };
}

async function stripeConnected(opts = {}) {
  const gw = fakeGateway(opts);
  const ctx = setup({ stripe: gw });
  const { url } = await ctx.pay.stripeConnectUrl("s1", { uid: "u1", redirectUri: "https://fn.test/cb" });
  await ctx.pay.stripeConnectCallback({ code: "ac_1", state: new URL(url).searchParams.get("state") });
  return { ...ctx, gw };
}

const invoiceDoc = (db, id) => db.store.get(`PayInvoice/${id}`);
const txsFor = (db, invoiceId) => [...db.store.entries()].filter(([k, v]) => k.startsWith("PayTransaction/") && v.source_id === invoiceId).map(([k, v]) => ({ id: k.split("/")[1], ...v }));
const sessionEvent = (id, session, extra = {}) => ({ id, type: "checkout.session.completed", account: "acct_123", livemode: true, data: { object: { payment_status: "paid", livemode: true, customer_details: { email: "pat@x.com" }, ...session } }, ...extra });

async function sentInvoice(pay, cents = 12000, extra = {}) {
  const inv = await pay.save("invoice", "s1", { customer_name: "Pat", customer_email: "pat@x.com", items: [{ name: "Work", qty: 1, unit_cents: cents }], ...extra });
  await pay.invoiceAction("s1", inv.id, "send", { channels: {} });
  return inv;
}

// ===================================================================== B15 ====
test("B15: editing an invoice expires its open Checkout Session; a stale session paid for less leaves it partly paid and flagged", async () => {
  const { pay, gw, db } = await stripeConnected();
  const inv = await sentInvoice(pay, 12000);
  const first = await pay.createCheckout("invoice", inv.public_token, {});
  assert.equal(invoiceDoc(db, inv.id).checkout_session_id, first.session_id);

  // Staff raise the price while the customer has the checkout open.
  await pay.save("invoice", "s1", { customer_name: "Pat", customer_email: "pat@x.com", items: [{ name: "Work", qty: 1, unit_cents: 15000 }] }, inv.id);
  assert.deepEqual(gw.calls.find((c) => c[0] === "expire"), ["expire", "acct_123", first.session_id], "the old session is expired");
  assert.equal(invoiceDoc(db, inv.id).checkout_session_id, null, "and forgotten");
  assert.equal(invoiceDoc(db, inv.id).total_cents, 15000);

  // Stripe still delivers a payment for the old amount (it completed just before the expiry landed).
  const old = gw.sessions.get(first.session_id);
  const r = await pay.handleStripeEvent(sessionEvent("evt_old", { id: first.session_id, amount_total: 12000, currency: "usd", payment_intent: "pi_old", metadata: old.metadata }));
  assert.equal(r.ok, true);
  let cur = invoiceDoc(db, inv.id);
  assert.deepEqual([cur.status, cur.amount_paid_cents, cur.amount_due_cents, cur.needs_review, cur.review_reason], ["partially_paid", 12000, 3000, true, "underpaid"]);
  assert.equal(txsFor(db, inv.id).find((t) => t.id === `stripe_${first.session_id}`).status, "succeeded", "the money is recorded");

  // The customer sees the balance and pays it: a new session for 30.00, not 150.00.
  const pub = await pay.getPublic("invoice", inv.public_token);
  assert.deepEqual([pub.status, pub.amount_paid_cents, pub.amount_due_cents], ["partially_paid", 12000, 3000]);
  const second = await pay.createCheckout("invoice", inv.public_token, {});
  assert.notEqual(second.session_id, first.session_id);
  assert.equal(gw.sessions.get(second.session_id).amount_total, 3000);
  await pay.handleStripeEvent(sessionEvent("evt_bal", { id: second.session_id, amount_total: 3000, currency: "usd", payment_intent: "pi_bal", metadata: gw.sessions.get(second.session_id).metadata }));
  cur = invoiceDoc(db, inv.id);
  assert.deepEqual([cur.status, cur.amount_paid_cents, cur.amount_due_cents, cur.needs_review], ["paid", 15000, 0, false]);
  assert.deepEqual(cur.payment_transaction_ids, [`stripe_${first.session_id}`, `stripe_${second.session_id}`]);
});

test("B15: currency mismatch is flagged and blocks more online payments; overpayment is paid but flagged; staff can settle the balance offline", async () => {
  const { pay, gw, db } = await stripeConnected();
  const a = await sentInvoice(pay, 5000);
  const s1 = await pay.createCheckout("invoice", a.public_token, {});
  await pay.handleStripeEvent(sessionEvent("evt_eur", { id: s1.session_id, amount_total: 5000, currency: "eur", payment_intent: "pi_eur", metadata: gw.sessions.get(s1.session_id).metadata }));
  const cur = invoiceDoc(db, a.id);
  assert.notEqual(cur.status, "paid");
  assert.deepEqual([cur.needs_review, cur.review_reason, cur.amount_paid_cents || 0], [true, "currency_mismatch", 0]);
  assert.equal(txsFor(db, a.id)[0].review_reason, "currency_mismatch");
  assert.equal((await pay.getPublic("invoice", a.public_token)).on_hold, true);
  await assert.rejects(pay.createCheckout("invoice", a.public_token, {}), /being reviewed/);

  const b = await sentInvoice(pay, 5000);
  const s2 = await pay.createCheckout("invoice", b.public_token, {});
  await pay.handleStripeEvent(sessionEvent("evt_over", { id: s2.session_id, amount_total: 6000, currency: "usd", payment_intent: "pi_over", metadata: gw.sessions.get(s2.session_id).metadata }));
  assert.deepEqual(["status", "needs_review", "review_reason", "overpaid_cents"].map((k) => invoiceDoc(db, b.id)[k]), ["paid", true, "overpaid", 1000]);

  // Partly paid, then "Mark as paid offline": only the balance is recorded.
  const c = await sentInvoice(pay, 8000);
  const s3 = await pay.createCheckout("invoice", c.public_token, {});
  await pay.handleStripeEvent(sessionEvent("evt_part", { id: s3.session_id, amount_total: 5000, currency: "usd", payment_intent: "pi_part", metadata: gw.sessions.get(s3.session_id).metadata }));
  assert.equal(invoiceDoc(db, c.id).status, "partially_paid");
  await assert.rejects(pay.invoiceAction("s1", c.id, "void"), /Refund the payment/);
  await assert.rejects(pay.save("invoice", "s1", { customer_name: "Pat", items: [{ name: "Work", qty: 1, unit_cents: 1 }] }, c.id), /cannot be edited/);
  await pay.invoiceAction("s1", c.id, "record_payment", { method: "cash" });
  const manual = txsFor(db, c.id).find((t) => t.mode === "manual");
  assert.equal(manual.amount_cents, 3000);
  assert.deepEqual([invoiceDoc(db, c.id).status, invoiceDoc(db, c.id).amount_paid_cents], ["paid", 8000]);
  await assert.rejects(pay.invoiceAction("s1", c.id, "record_payment", { method: "cash" }), /already paid/);
});

test("B15: an edit while the customer is completing Checkout applies that payment and refuses the edit; a session for another amount is never reused", async () => {
  const { pay, gw, db } = await stripeConnected();
  const inv = await sentInvoice(pay, 12000);
  const co = await pay.createCheckout("invoice", inv.public_token, {});
  const s = gw.sessions.get(co.session_id);
  Object.assign(s, { status: "complete", payment_status: "paid", payment_intent: "pi_done", customer_details: { email: "pat@x.com" } });
  await assert.rejects(pay.save("invoice", "s1", { customer_name: "Pat", items: [{ name: "Work", qty: 1, unit_cents: 99 }] }, inv.id), /just paid/);
  assert.deepEqual([invoiceDoc(db, inv.id).status, invoiceDoc(db, inv.id).total_cents], ["paid", 12000]);

  // Reuse only for the same amount: a session for 120.00 is expired, not handed out, when the invoice owes 100.00.
  const inv2 = await sentInvoice(pay, 12000);
  const c1 = await pay.createCheckout("invoice", inv2.public_token, {});
  db.store.set(`PayInvoice/${inv2.id}`, { ...invoiceDoc(db, inv2.id), amount_paid_cents: 2000, status: "partially_paid" });
  const c2 = await pay.createCheckout("invoice", inv2.public_token, {});
  assert.notEqual(c2.session_id, c1.session_id);
  assert.equal(gw.sessions.get(c1.session_id).status, "expired");
  assert.equal(gw.sessions.get(c2.session_id).amount_total, 10000);
});

test("B15: voiding expires the Checkout Session; money arriving after a void is flagged for a refund and the invoice stays void", async () => {
  const { pay, gw, db } = await stripeConnected();
  const inv = await sentInvoice(pay, 4000);
  const co = await pay.createCheckout("invoice", inv.public_token, {});
  await pay.invoiceAction("s1", inv.id, "void");
  assert.equal(gw.sessions.get(co.session_id).status, "expired");
  assert.equal(invoiceDoc(db, inv.id).checkout_session_id, null);
  await pay.handleStripeEvent(sessionEvent("evt_late", { id: co.session_id, amount_total: 4000, currency: "usd", payment_intent: "pi_late", metadata: gw.sessions.get(co.session_id).metadata }));
  assert.equal(invoiceDoc(db, inv.id).status, "void");
  const t = txsFor(db, inv.id)[0];
  assert.deepEqual([t.needs_refund, t.review_reason], [true, "paid_after_void"]);
});

test("B15: test-mode payments charge what is owed (the balance of a partly paid invoice)", async () => {
  const { pay, billing, db } = setup();
  await billing.connectStripe("sub_s1", {});
  const inv = await sentInvoice(pay, 9000);
  db.store.set(`PayInvoice/${inv.id}`, { ...invoiceDoc(db, inv.id), status: "partially_paid", amount_paid_cents: 4000, payment_transaction_ids: ["earlier"], transaction_id: "earlier" });
  const r = await pay.publicPay("invoice", inv.public_token, { card: GOOD, payer: { idempotency_key: "bal-1" } });
  assert.equal(r.amount_cents, 5000);
  assert.deepEqual([invoiceDoc(db, inv.id).status, invoiceDoc(db, inv.id).amount_paid_cents, invoiceDoc(db, inv.id).paid_test_mode], ["paid", 9000, true]);
});

// ===================================================================== B14 ====
test("B14: after a live Stripe connection is disconnected, test mode does not come back by itself; turning it on again is explicit", async () => {
  const gw = fakeGateway({ connectReady: false }); // Stripe keys, but no Connect client id: test mode is allowed
  const { pay, db } = setup({ stripe: gw });
  await pay.mockConnect("s1");
  assert.equal((await pay.connection("s1")).mode, "test");
  const { url } = await pay.stripeConnectUrl("s1", { uid: "u1", redirectUri: "https://fn.test/cb" });
  await pay.stripeConnectCallback({ code: "ac_1", state: new URL(url).searchParams.get("state") });
  assert.deepEqual([(await pay.connection("s1")).mode, (await pay.connection("s1")).connected], ["stripe", true]);
  assert.equal(db.store.get("BillingAccount/sub_s1").stripe_connect.connected, false, "going live switched test mode off");
  await assert.rejects(pay.mockConnect("s1"), /takes live payments/);

  const inv = await sentInvoice(pay, 5000);
  await pay.stripeDisconnect("s1");
  const conn = await pay.connection("s1");
  assert.deepEqual([conn.mode, conn.connected], ["stripe", false], "no silent fallback to the mock");
  const pub = await pay.getPublic("invoice", inv.public_token);
  assert.deepEqual([pub.payments_ready, pub.test_cards.length], [false, 0]);
  await assert.rejects(pay.publicPay("invoice", inv.public_token, { card: GOOD }), /not finished setting up/);

  // Legacy data: a mock connection older than the live disconnect never counts.
  db.store.set("BillingAccount/sub_s1", { ...db.store.get("BillingAccount/sub_s1"), stripe_connect: { connected: true, account_id: "acct_mock_old", connected_at: "2026-01-01T00:00:00.000Z" } });
  assert.equal((await pay.connection("s1")).connected, false);
  // Switching test mode on again after the disconnect is a deliberate act and works.
  await pay.mockConnect("s1");
  assert.deepEqual([(await pay.connection("s1")).mode, (await pay.connection("s1")).connected], ["test", true]);
});

test("B14: when the server can connect live Stripe, an existing test-mode connection is unreachable (no 4242 on the public page)", async () => {
  const db = makeDb();
  const before = setup({ db }); // no Stripe on the server yet
  await before.pay.mockConnect("s1");
  const inv = await sentInvoice(before.pay, 5000);
  assert.equal((await before.pay.getPublic("invoice", inv.public_token)).test_cards.length, 3);
  const after = setup({ db, stripe: fakeGateway({ connectReady: true }) }); // Stripe Connect configured
  const conn = await after.pay.connection("s1");
  assert.deepEqual([conn.mode, conn.connected], ["stripe", false]);
  assert.equal((await after.pay.getPublic("invoice", inv.public_token)).test_cards.length, 0);
  await assert.rejects(after.pay.publicPay("invoice", inv.public_token, { card: GOOD }), /not finished setting up/);
  await assert.rejects(after.pay.mockConnect("s1"), /Use Connect with Stripe/);
});

test("B14: stats leave test-mode money out (mock and Stripe test keys) and report it separately", async () => {
  const { pay, billing, db, clock } = setup();
  await billing.connectStripe("sub_s1", {});
  const inv = await sentInvoice(pay, 5000);
  await pay.publicPay("invoice", inv.public_token, { card: GOOD, payer: { idempotency_key: "s-1" } });
  await pay.recordManual("s1", { amount_cents: 2500, method: "cash" });
  db.store.set("PayTransaction/stripe_test", { account_id: "s1", source: "link", amount_cents: 7000, status: "succeeded", mode: "stripe", livemode: false, created_at: new Date(clock.t).toISOString() });
  db.store.set("PayTransaction/stripe_live", { account_id: "s1", source: "link", amount_cents: 1000, status: "succeeded", mode: "stripe", livemode: true, created_at: new Date(clock.t).toISOString() });
  db.store.set("PaySubscription/t1", { account_id: "s1", status: "active", mode: "test", price_cents: 3000, interval: "month", interval_count: 1 });
  db.store.set("PaySubscription/l1", { account_id: "s1", status: "active", mode: "stripe", livemode: true, price_cents: 2000, interval: "month", interval_count: 1 });
  const s = await pay.stats("s1");
  assert.deepEqual([s.gross_cents, s.transactions, s.test_gross_cents, s.test_transactions], [3500, 2, 12000, 2]);
  assert.deepEqual([s.mrr_cents, s.active_subscriptions, s.test_subscriptions], [2000, 1, 1]);
  assert.equal(isTestPayment(db.store.get(`PayInvoice/${inv.id}`)), true, "an invoice paid in test mode is marked");
});

test("B14: test-mode payments start no workflow in production (emulator and tests still do), like memberships", () => {
  const keys = ["GCLOUD_PROJECT", "FUNCTIONS_EMULATOR"];
  const saved = Object.fromEntries(keys.map((k) => [k, process.env[k]]));
  const restore = () => { for (const k of keys) { if (saved[k] === undefined) delete process.env[k]; else process.env[k] = saved[k]; } };
  try {
    const tx = { account_id: "s1", status: "succeeded", amount_cents: 500, source: "link", customer_email: "a@x.com" };
    const paid = { account_id: "s1", status: "paid", total_cents: 500 };
    const sub = { account_id: "s1", status: "active", product_name: "Club" };
    process.env.GCLOUD_PROJECT = "nirantarcrm";
    delete process.env.FUNCTIONS_EMULATOR;
    assert.deepEqual(engine.detectPaymentEvents("t1", null, { ...tx, mode: "test" }), []);
    assert.deepEqual(engine.detectPaymentEvents("t1", null, { ...tx, mode: "stripe", livemode: false }), []);
    assert.equal(engine.detectPaymentEvents("t1", null, { ...tx, mode: "stripe", livemode: true }).length, 2, "live payments still fire (payment_received + order_submitted)");
    assert.deepEqual(engine.detectInvoiceEvents("i1", { ...paid, status: "sent" }, { ...paid, paid_test_mode: true }), []);
    assert.equal(engine.detectInvoiceEvents("i1", { ...paid, status: "sent" }, paid).length, 1);
    assert.deepEqual(engine.detectSubscriptionEvents("p1", null, { ...sub, mode: "test" }), []);
    assert.equal(engine.detectSubscriptionEvents("p1", null, { ...sub, mode: "stripe" }).length, 1);
    process.env.FUNCTIONS_EMULATOR = "true";
    assert.equal(engine.detectPaymentEvents("t1", null, { ...tx, mode: "test" }).length, 2, "the emulator keeps firing so workflows can be tried");
    process.env.GCLOUD_PROJECT = "demo-nirantar";
    delete process.env.FUNCTIONS_EMULATOR;
    assert.equal(engine.detectSubscriptionEvents("p1", null, { ...sub, mode: "test" }).length, 1, "demo projects are not production");
  } finally {
    restore();
  }
});

test("B14: test-mode subscriptions are not charged once the sub-account's test mode is off", async () => {
  const { pay, billing, db, clock } = setup();
  await billing.connectStripe("sub_s1", {});
  const prod = await pay.save("product", "s1", { name: "Club", price_cents: 2000, interval: "month" });
  const link = await pay.save("link", "s1", { name: "Club", items: [{ name: "Club", qty: 1, unit_cents: 2000, product_id: prod.id }] });
  await pay.publicPay("link", link.public_token, { card: GOOD, payer: { email: "m@x.com", name: "Mo" } });
  await pay.stripeDisconnect("s1"); // "Turn off test mode"
  clock.t = Date.UTC(2026, 11, 5);
  assert.deepEqual(await pay.renewSubscriptions(), []);
  assert.equal([...db.store.values()].filter((v) => v.source === "subscription").length, 0, "no test charge was made");
});

test("B14: the legacy `payments` callable's connect goes through the guarded test-mode switch and sees the Stripe gateway", () => {
  const src = fs.readFileSync(path.join(__dirname, "../src/billing/api.js"), "utf8");
  const body = src.slice(src.indexOf("const payments = onCall("), src.indexOf("/** Public, unauthenticated"));
  assert.match(body, /data\.action === "connect" \? svc\.mockConnect\(accountId\)/);
  assert.doesNotMatch(body, /b\.connectStripe\(/);
  assert.match(src, /createPaymentsService\(\{ db, provider: getProvider\(\), billing: billingService\(\), stripe: require\("\.\/stripe"\)\.getStripeGateway\(\) \}\)/);
});

// ====================================================================== B7 ====
test("B7: the daily job pages past any cap: every recurring template, reminder, renewal and expiring estimate is handled", async () => {
  const { pay, billing, db, clock } = setup();
  await billing.connectStripe("sub_s1", {});
  for (let i = 0; i < 7; i++) {
    await pay.save("invoice", "s1", { customer_name: `R${i}`, customer_email: `r${i}@x.com`, items: [{ name: "Retainer", qty: 1, unit_cents: 1000 }], recurring: { interval: "month", interval_count: 1, start_date: "2026-11-01", due_in_days: 7, channels: { email: false, sms: false } } });
  }
  for (let i = 0; i < 5; i++) {
    const inv = await sentInvoice(pay, 1000, { due_date: "2026-10-30" });
    assert.ok(inv.id);
  }
  for (let i = 0; i < 5; i++) {
    db.store.set(`PaySubscription/sub${i}`, { account_id: "s1", status: "active", mode: "test", product_name: "Club", price_cents: 1500, interval: "month", interval_count: 1, anchor_at: "2026-10-01T09:00:00.000Z", next_billing_at: "2026-11-01T09:00:00.000Z", cycles: 1, created_at: "2026-10-01T09:00:00.000Z", customer_name: "M", customer_email: "m@x.com" });
  }
  for (let i = 0; i < 5; i++) {
    const est = await pay.save("estimate", "s1", { customer_name: "E", items: [{ name: "X", qty: 1, unit_cents: 100 }], expires_on: "2026-10-31" });
    await pay.estimateAction("s1", est.id, "send", { channels: {} });
  }
  await pay.saveSettings("s1", { reminders: { enabled: true, offsets: [1], channels: { email: true, sms: false } } });
  clock.t = Date.UTC(2026, 10, 2, 9);
  const out = await pay.tick(clock.t, { pageSize: 2 });
  assert.deepEqual([out.recurring.length, out.reminders.length, out.renewals.length, out.expired_estimates, out.complete, out.cursor], [7, 5, 5, 5, true, null]);
  assert.deepEqual(out.errors, []);
  // Running it again finds nothing new to do (every step is idempotent).
  const again = await pay.tick(clock.t, { pageSize: 2 });
  assert.deepEqual([again.recurring.length, again.reminders.length, again.renewals.length, again.expired_estimates], [0, 0, 0, 0]);
});

test("B7: out of time, each step stops, the stored cursor resumes it on the next run, and nothing is done twice", async () => {
  let wall = 0;
  const { pay, billing, db, clock } = setup({ wallClock: () => (wall += 1000) }); // every look at the clock costs a second
  await billing.connectStripe("sub_s1", {});
  for (let i = 0; i < 9; i++) {
    await pay.save("invoice", "s1", { customer_name: `R${i}`, items: [{ name: "Retainer", qty: 1, unit_cents: 1000 }], recurring: { interval: "month", interval_count: 1, start_date: "2026-11-01", due_in_days: 7, channels: { email: false, sms: false } } });
  }
  for (let i = 0; i < 6; i++) {
    db.store.set(`PaySubscription/sub${i}`, { account_id: "s1", status: i % 2 ? "past_due" : "active", mode: "test", product_name: "Club", price_cents: 1500, interval: "month", interval_count: 1, anchor_at: "2026-10-01T09:00:00.000Z", next_billing_at: "2026-11-01T09:00:00.000Z", next_retry_at: "2026-11-01T09:00:00.000Z", retry_count: i % 2, cycles: 1, created_at: "2026-10-01T09:00:00.000Z", customer_name: "M" });
  }
  clock.t = Date.UTC(2026, 10, 2, 9);
  // Two short runs (a few documents each), then one with time to spare.
  const runs = [];
  for (const budgetMs of [12000, 12000, 10 * 60 * 1000]) runs.push(await pay.scheduledTick({ budgetMs, nowMs: clock.t }));
  assert.equal(runs[0].complete, false, "the first run ran out of time");
  assert.ok(runs[0].recurring.length > 0 && runs[0].recurring.length < 9, `it stopped part way (${runs[0].recurring.length} of 9)`);
  assert.equal(runs[1].complete, false);
  const [r0, r1] = runs.map((r) => r.recurring.map((x) => x.template));
  assert.ok(r1.length > 0 && r1.every((id) => !r0.includes(id)) && r1.every((id) => id > r0.at(-1)), "the second run carried on after the first one's cursor");
  assert.equal(runs.at(-1).complete, true, JSON.stringify({ runs: runs.length, cursor: runs.at(-1).cursor, errors: runs.at(-1).errors }));
  assert.equal(db.store.get("BillingConfig/payments_tick_state").cursor, null);
  assert.equal(runs.flatMap((r) => r.recurring).length, 9, "each template generated once");
  const children = [...db.store.keys()].filter((k) => /^PayInvoice\/.+_c1$/.test(k));
  assert.equal(children.length, 9);
  const numbers = children.map((k) => db.store.get(k).number);
  assert.equal(new Set(numbers).size, 9, "unique numbers");
  assert.equal(runs.flatMap((r) => r.renewals).length, 6, "each subscription renewed once");
  assert.equal([...db.store.keys()].filter((k) => k.startsWith("PayTransaction/paysub_")).length, 6);
});

test("B7: overlapping renewal runs charge a subscription once; one broken document does not block the rest", async () => {
  const { pay, billing, db, clock } = setup();
  await billing.connectStripe("sub_s1", {});
  const base = { account_id: "s1", status: "active", mode: "test", product_name: "Club", price_cents: 1500, interval_count: 1, anchor_at: "2026-10-01T09:00:00.000Z", next_billing_at: "2026-11-01T09:00:00.000Z", cycles: 1, created_at: "2026-10-01T09:00:00.000Z", customer_name: "M" };
  db.store.set("PaySubscription/a_broken", { ...base, interval: "fortnight" }); // first in id order, throws
  db.store.set("PaySubscription/b_ok", { ...base, interval: "month" });
  clock.t = Date.UTC(2026, 10, 2, 9);
  const [r1, r2] = await Promise.all([pay.tick(clock.t), pay.tick(clock.t)]);
  assert.equal(r1.renewals.length + r2.renewals.length, 1, "renewed once across both runs");
  assert.equal([...db.store.keys()].filter((k) => k.startsWith("PayTransaction/paysub_b_ok")).length, 1);
  assert.ok([...r1.errors, ...r2.errors].some((e) => /a_broken/.test(e)), "the broken one is reported");
  assert.equal(db.store.get("PaySubscription/b_ok").renew_lock_until, null, "claim released");
});

// ==================================================================== P5-1 ====
test("P5-1: a settings save racing an invoice never rolls back the number counter", async () => {
  const { pay, db } = setup();
  await pay.save("invoice", "s1", { customer_name: "A", items: [{ name: "X", qty: 1, unit_cents: 100 }] }); // INV-1001
  const gate = pauseAfterRead(db, "PaySettings", { skip: 1 }); // saveSettings: getSettings, then its write transaction
  const saving = pay.saveSettings("s1", { invoice_footer: "Thanks!" });
  await gate.reached;
  const b = await pay.save("invoice", "s1", { customer_name: "B", items: [{ name: "X", qty: 1, unit_cents: 100 }] });
  gate.release();
  await saving;
  gate.restore();
  assert.equal(b.number, "INV-1002");
  const st = db.store.get("PaySettings/s1");
  assert.deepEqual([st.next_invoice_number, st.invoice_footer], [1003, "Thanks!"]);
  const c = await pay.save("invoice", "s1", { customer_name: "C", items: [{ name: "X", qty: 1, unit_cents: 100 }] });
  assert.equal(c.number, "INV-1003");
});

test("P5-1: numbers stay unique per account (parallel creation, a counter that was rolled back before)", async () => {
  const { pay, db } = setup();
  const made = await Promise.all(Array.from({ length: 5 }, (_, i) => pay.save("invoice", "s1", { customer_name: `P${i}`, items: [{ name: "X", qty: 1, unit_cents: 100 }] })));
  assert.deepEqual(made.map((m) => m.number).sort(), ["INV-1001", "INV-1002", "INV-1003", "INV-1004", "INV-1005"]);
  db.store.set("PaySettings/s1", { ...db.store.get("PaySettings/s1"), next_invoice_number: 1002 }); // damage from before the fix
  const next = await pay.save("invoice", "s1", { customer_name: "N", items: [{ name: "X", qty: 1, unit_cents: 100 }] });
  assert.equal(next.number, "INV-1006", "numbers already used are skipped");
  assert.equal(db.store.get("PaySettings/s1").next_invoice_number, 1007);
  // Another account has its own series.
  const other = await pay.save("invoice", "s2", { customer_name: "O", items: [{ name: "X", qty: 1, unit_cents: 100 }] });
  assert.equal(other.number, "INV-1001");
  // Stripe account updates write only the Stripe fields.
  db.store.set("PaySettings/s1", { ...db.store.get("PaySettings/s1"), stripe: { connected: true, account_id: "acct_9" }, stripe_account_id: "acct_9" });
  await pay.handleStripeEvent({ id: "evt_acc", type: "account.updated", account: "acct_9", data: { object: { id: "acct_9", charges_enabled: true, payouts_enabled: true } } });
  assert.deepEqual([db.store.get("PaySettings/s1").next_invoice_number, db.store.get("PaySettings/s1").stripe.charges_enabled], [1007, true]);
});

test("P5-1: an issued invoice is voided (number kept), never deleted; a draft that never went out is deleted; estimates convert once", async () => {
  const { pay, db } = setup();
  const draft = await pay.save("invoice", "s1", { customer_name: "D", items: [{ name: "X", qty: 1, unit_cents: 100 }] });
  const issued = await sentInvoice(pay, 100);
  const r = await pay.remove("invoice", "s1", issued.id);
  assert.equal(r.voided, true);
  assert.deepEqual([invoiceDoc(db, issued.id).status, invoiceDoc(db, issued.id).number], ["void", issued.number]);
  assert.equal((await pay.remove("invoice", "s1", issued.id)).voided, true, "deleting a void invoice keeps it");
  assert.ok(invoiceDoc(db, issued.id));
  await pay.remove("invoice", "s1", draft.id);
  assert.equal(invoiceDoc(db, draft.id), undefined);

  const est = await pay.save("estimate", "s1", { customer_name: "E", items: [{ name: "X", qty: 1, unit_cents: 100 }] });
  const both = await Promise.allSettled([pay.estimateAction("s1", est.id, "convert"), pay.estimateAction("s1", est.id, "convert")]);
  assert.equal(both.filter((x) => x.status === "fulfilled").length, 1);
  assert.equal([...db.store.values()].filter((v) => v.estimate_id === est.id).length, 1, "one invoice for two clicks");
});

// ============================================================= C11 / C12 ====
const SUB_META = (linkId) => ({ app: "nirantar", account_id: "s1", source_type: "link", source_id: linkId, payer_name: "Mo Payer", payer_phone: "+15550000" });

async function subscriptionLink(pay) {
  const prod = await pay.save("product", "s1", { name: "Club", price_cents: 5000, interval: "month" });
  return pay.save("link", "s1", { name: "Club", items: [{ name: "Club", qty: 1, unit_cents: 5000, product_id: prod.id }] });
}

test("C11: invoice.paid before checkout.session.completed is parked, then applied when the subscription exists (Basil shapes)", async () => {
  const { pay, gw, db } = await stripeConnected();
  const link = await subscriptionLink(pay);
  gw.invoicePayments.in_first = [{ id: "inpay_1", status: "paid", is_default: true, payment: { type: "payment_intent", payment_intent: "pi_first" } }];
  // Basil invoice: no `subscription`, no `payment_intent`; the subscription and its metadata sit under `parent`.
  const early = await pay.handleStripeEvent({
    id: "evt_inv", type: "invoice.paid", account: "acct_123", created: 1000, livemode: true,
    data: { object: { id: "in_first", object: "invoice", billing_reason: "subscription_create", amount_paid: 5000, currency: "usd", customer_email: "mo@x.com", customer_name: "Mo Payer", parent: { type: "subscription_details", subscription_details: { subscription: "sub_A", metadata: SUB_META(link.id) } } } },
  });
  assert.deepEqual(early, { pending: true, waiting_for: "sub_A" });
  const parked = db.store.get("PayWebhookEvent/evt_inv");
  assert.equal(parked.pending, true);
  assert.doesNotMatch(JSON.stringify(parked.event), /mo@x\.com|Mo Payer|\+15550000/, "no customer details are kept");

  await pay.handleStripeEvent({ id: "evt_cs", type: "checkout.session.completed", account: "acct_123", data: { object: { id: "cs_A", payment_status: "paid", amount_total: 5000, currency: "usd", livemode: true, subscription: "sub_A", customer: "cus_A", customer_details: { email: "mo@x.com", name: "Mo Payer" }, metadata: SUB_META(link.id) } } });
  const tx = db.store.get("PayTransaction/stripe_cs_A");
  assert.equal(tx.provider_payment_intent, "pi_first", "the parked invoice.paid filled in the first payment's id");
  assert.deepEqual([db.store.get("PayWebhookEvent/evt_inv").pending, db.store.get("PayWebhookEvent/evt_inv").event], [false, null]);
  assert.equal((await pay.refund("s1", "stripe_cs_A", {})).status, "refunded", "so it can be refunded");

  // Not ours (no metadata): ignored, not parked.
  const foreign = await pay.handleStripeEvent({ id: "evt_x", type: "invoice.paid", account: "acct_123", data: { object: { id: "in_x", parent: { subscription_details: { subscription: "sub_other", metadata: {} } } } } });
  assert.equal(foreign.ignored, "unknown subscription");
  assert.equal(db.store.get("PayWebhookEvent/evt_x").pending, undefined);
});

test("C12: renewals get their payment id from the invoice's payments (Basil); a failed lookup makes Stripe retry; duplicates apply once", async () => {
  const { pay, gw, db } = await stripeConnected();
  const link = await subscriptionLink(pay);
  await pay.handleStripeEvent({ id: "evt_cs", type: "checkout.session.completed", account: "acct_123", data: { object: { id: "cs_B", payment_status: "paid", amount_total: 5000, currency: "usd", livemode: true, subscription: "sub_B", customer: "cus_B", customer_details: { email: "mo@x.com" }, metadata: SUB_META(link.id) } } });
  const subId = [...db.store.entries()].find(([k, v]) => k.startsWith("PaySubscription/") && v.stripe_subscription_id === "sub_B")[0].split("/")[1];
  const cycles0 = db.store.get(`PaySubscription/${subId}`).cycles;
  const renewal = (id, type, extra = {}) => ({ id, type, account: "acct_123", created: 2000, livemode: true, data: { object: { id: "in_2", object: "invoice", billing_reason: "subscription_cycle", amount_paid: 5000, currency: "usd", parent: { subscription_details: { subscription: "sub_B", metadata: SUB_META(link.id) } }, lines: { data: [{ period: { start: 1800000000, end: 1802592000 } }] }, ...extra } } });

  gw.failInvoicePayments = true;
  await assert.rejects(pay.handleStripeEvent(renewal("evt_r1", "invoice.paid")), /unreachable/);
  assert.equal(db.store.get("PayTransaction/stripe_in_2"), undefined, "nothing recorded without the payment id");
  assert.equal(db.store.get("PayWebhookEvent/evt_r1"), undefined, "the receipt is dropped so Stripe's retry is processed");
  gw.failInvoicePayments = false;
  gw.invoicePayments.in_2 = [{ status: "paid", is_default: true, payment: { type: "payment_intent", payment_intent: "pi_renew" } }];
  assert.equal((await pay.handleStripeEvent(renewal("evt_r1", "invoice.paid"))).ok, true);
  assert.equal((await pay.handleStripeEvent(renewal("evt_r2", "invoice.payment_succeeded"))).duplicate, true, "same invoice, second event type");
  const tx = db.store.get("PayTransaction/stripe_in_2");
  assert.deepEqual([tx.provider_payment_intent, tx.livemode, tx.stripe_invoice_id], ["pi_renew", true, "in_2"]);
  assert.equal(db.store.get(`PaySubscription/${subId}`).cycles, cycles0 + 1, "the subscription advanced once");

  // Expanded payments in the payload: no API call needed.
  const before = gw.calls.filter((c) => c[0] === "invoice_payments").length;
  await pay.handleStripeEvent({ ...renewal("evt_r3", "invoice.paid"), data: { object: { ...renewal("x", "x").data.object, id: "in_3", payments: { data: [{ status: "paid", payment: { type: "payment_intent", payment_intent: "pi_inline" } }] } } } });
  assert.equal(db.store.get("PayTransaction/stripe_in_3").provider_payment_intent, "pi_inline");
  assert.equal(gw.calls.filter((c) => c[0] === "invoice_payments").length, before);

  // A refund made in Stripe syncs back to the renewal through its payment id.
  await pay.handleStripeEvent({ id: "evt_rf", type: "charge.refunded", account: "acct_123", data: { object: { id: "ch_9", payment_intent: "pi_renew", amount_refunded: 5000 } } });
  assert.equal(db.store.get("PayTransaction/stripe_in_2").status, "refunded");

  // invoice_payment.paid fills in a renewal recorded without its id.
  db.store.set("PayTransaction/stripe_in_4", { account_id: "s1", source: "subscription", status: "succeeded", amount_cents: 5000, mode: "stripe", provider_payment_intent: null, provider_charge_id: null });
  await pay.handleStripeEvent({ id: "evt_ip", type: "invoice_payment.paid", account: "acct_123", data: { object: { id: "inpay_4", object: "invoice_payment", invoice: "in_4", status: "paid", payment: { type: "payment_intent", payment_intent: "pi_4" } } } });
  assert.equal(db.store.get("PayTransaction/stripe_in_4").provider_payment_intent, "pi_4");
});

test("C11: an older customer.subscription.updated never undoes a newer change; parked events expire after a week in the daily sweep", async () => {
  const { pay, db, clock } = await stripeConnected();
  const link = await subscriptionLink(pay);
  await pay.handleStripeEvent({ id: "evt_cs", type: "checkout.session.completed", account: "acct_123", data: { object: { id: "cs_C", payment_status: "paid", amount_total: 5000, currency: "usd", subscription: "sub_C", customer: "cus_C", customer_details: { email: "mo@x.com" }, metadata: SUB_META(link.id) } } });
  const subKey = [...db.store.entries()].find(([k, v]) => k.startsWith("PaySubscription/") && v.stripe_subscription_id === "sub_C")[0];
  await pay.handleStripeEvent({ id: "evt_del", type: "customer.subscription.deleted", account: "acct_123", created: 3000, data: { object: { id: "sub_C", object: "subscription", status: "canceled", metadata: SUB_META(link.id) } } });
  const stale = await pay.handleStripeEvent({ id: "evt_upd", type: "customer.subscription.updated", account: "acct_123", created: 2000, data: { object: { id: "sub_C", object: "subscription", status: "active", metadata: SUB_META(link.id) } } });
  assert.equal(stale.ignored, "stale event");
  assert.equal(db.store.get(subKey).status, "canceled");

  // A parked event whose checkout never arrives is dropped by the sweep after 7 days.
  await pay.handleStripeEvent({ id: "evt_orphan", type: "invoice.paid", account: "acct_123", created: 4000, data: { object: { id: "in_o", amount_paid: 100, parent: { subscription_details: { subscription: "sub_never", metadata: SUB_META(link.id) } } } } });
  assert.equal(db.store.get("PayWebhookEvent/evt_orphan").pending, true);
  clock.t += 2 * 86400000;
  assert.deepEqual((await pay.tick(clock.t)).parked_webhooks, { replayed: 0, expired: 0 });
  clock.t += 6 * 86400000;
  assert.deepEqual((await pay.tick(clock.t)).parked_webhooks, { replayed: 0, expired: 1 });
  assert.deepEqual([db.store.get("PayWebhookEvent/evt_orphan").pending, db.store.get("PayWebhookEvent/evt_orphan").event], [false, null]);
});

// =========================================================== data rights ====
test("every collection the Payments module writes is classified by the data-rights registry", () => {
  const classified = new Set([...reg.EXPORT_COLLECTIONS.map((c) => c.name), ...Object.keys(reg.EXCLUDED_COLLECTIONS), ...reg.NOT_WORKSPACE_DATA]);
  const src = fs.readFileSync(path.join(__dirname, "../src/billing/payments.js"), "utf8");
  const names = new Set([...src.matchAll(/collection\(\s*"([A-Za-z]+)"\s*\)/g)].map((m) => m[1]));
  for (const m of src.match(/const COLL = \{([\s\S]*?)\};/)[1].matchAll(/"([A-Za-z]+)"/g)) names.add(m[1]);
  assert.ok(names.has("PayWebhookEvent") && names.has("BillingConfig") && names.has("PaySettings"));
  for (const n of names) assert.ok(classified.has(n), `${n} is not classified in dataRights/collections.js`);
});
