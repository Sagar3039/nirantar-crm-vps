// Razorpay adapter, REST client, webhook verification, event normalization and provider registry (no network).
// Run with: cd functions && node --test test/billing-razorpay.test.js
const test = require("node:test");
const assert = require("node:assert");
const crypto = require("node:crypto");
const { createRazorpayClient } = require("../src/billing/providers/razorpayClient");
const { createRazorpayProvider, normalizeEvent } = require("../src/billing/providers/razorpay");
const { resolveProvider, providerInfo, isProduction, billingSecretOptions } = require("../src/billing/providers/registry");
const { asPaymentProvider } = require("../src/billing/providers/legacy");
const { mock } = require("../src/billing/provider");
const { fakeRazorpay } = require("./helpers/fakeRazorpay");

const NOW = Date.UTC(2026, 10, 1);
const hmac = (secret, data) => crypto.createHmac("sha256", secret).update(data).digest("hex");

function setup() {
  const rp = fakeRazorpay();
  const client = createRazorpayClient({ keyId: rp.keyId, keySecret: rp.keySecret, fetchImpl: rp.fetch, sleep: async () => {} });
  const p = createRazorpayProvider({ keyId: rp.keyId, keySecret: rp.keySecret, webhookSecret: rp.webhookSecret, client, clock: () => NOW });
  return { rp, client, p };
}

/** A fetch that answers from a list of responses and records the requests. */
function scripted(responses) {
  const calls = [];
  const fetchImpl = async (url, init) => {
    calls.push({ url, init });
    const r = responses.shift();
    if (r instanceof Error) throw r;
    return { ok: r.status < 300, status: r.status, text: async () => JSON.stringify(r.body ?? {}) };
  };
  return { calls, fetchImpl };
}

// ------------------------------------------------------------------ client ----
test("client: Basic auth with key_id:key_secret, JSON body, X-Razorpay-Account only when an account is given", async () => {
  const s = scripted([{ status: 200, body: { id: "order_1" } }, { status: 200, body: { id: "pay_1" } }]);
  const c = createRazorpayClient({ keyId: "rzp_test_K", keySecret: "S3CRET", fetchImpl: s.fetchImpl });
  await c.post("/orders", { amount: 100, currency: "INR" });
  await c.get("/payments/pay_1", { account: "acc_Sub123" });
  const [first, second] = s.calls;
  assert.equal(first.url, "https://api.razorpay.com/v1/orders");
  assert.equal(first.init.method, "POST");
  assert.equal(first.init.headers.Authorization, `Basic ${Buffer.from("rzp_test_K:S3CRET").toString("base64")}`);
  assert.equal(first.init.headers["Content-Type"], "application/json");
  assert.deepEqual(JSON.parse(first.init.body), { amount: 100, currency: "INR" });
  assert.equal(first.init.headers["X-Razorpay-Account"], undefined);
  assert.equal(second.init.headers["X-Razorpay-Account"], "acc_Sub123");
  assert.ok(first.init.signal, "every call has an abort signal (timeout)");
});

test("client: GETs are retried on 5xx / network errors; POSTs never are; errors are mapped without leaking the secret", async () => {
  let s = scripted([{ status: 503, body: {} }, new TypeError("socket hang up"), { status: 200, body: { id: "pay_1" } }]);
  let c = createRazorpayClient({ keyId: "rzp_test_K", keySecret: "S3CRET", fetchImpl: s.fetchImpl, sleep: async () => {} });
  assert.equal((await c.get("/payments/pay_1")).id, "pay_1");
  assert.equal(s.calls.length, 3);

  s = scripted([{ status: 502, body: { error: { code: "GATEWAY_ERROR", description: "Gateway down" } } }]);
  c = createRazorpayClient({ keyId: "rzp_test_K", keySecret: "S3CRET", fetchImpl: s.fetchImpl, sleep: async () => {} });
  await assert.rejects(c.post("/payments/create/recurring", {}), (e) => e.retryable === true && e.code === "unavailable" && e.name === "BillingError");
  assert.equal(s.calls.length, 1, "money-moving POST is not retried by the client");

  s = scripted([{ status: 400, body: { error: { code: "BAD_REQUEST_ERROR", description: "Amount exceeds maximum amount allowed", reason: "input_validation_failed" } } }]);
  c = createRazorpayClient({ keyId: "rzp_test_K", keySecret: "S3CRET", fetchImpl: s.fetchImpl });
  await assert.rejects(c.post("/orders", {}), (e) => e.code === "failed-precondition" && e.providerCode === "BAD_REQUEST_ERROR" && e.reason === "input_validation_failed" && /maximum amount/.test(e.message) && !e.retryable);

  s = scripted([{ status: 401, body: { error: { code: "BAD_REQUEST_ERROR", description: "The api key provided is invalid" } } }]);
  c = createRazorpayClient({ keyId: "rzp_test_K", keySecret: "S3CRET", fetchImpl: s.fetchImpl });
  await assert.rejects(c.get("/orders"), (e) => /RAZORPAY_KEY_ID/.test(e.message) && !e.message.includes("S3CRET") && !e.retryable);

  s = scripted([{ status: 429, body: {} }, { status: 429, body: {} }, { status: 429, body: {} }]);
  c = createRazorpayClient({ keyId: "rzp_test_K", keySecret: "S3CRET", fetchImpl: s.fetchImpl, sleep: async () => {} });
  await assert.rejects(c.get("/orders"), (e) => e.retryable && e.code === "unavailable");
  assert.equal(s.calls.length, 3, "1 try + 2 retries");
});

test("client: a hung request times out as a retryable error", async () => {
  const fetchImpl = (url, init) => new Promise((_, reject) => init.signal.addEventListener("abort", () => reject(Object.assign(new Error("aborted"), { name: "AbortError" }))));
  const c = createRazorpayClient({ keyId: "rzp_test_K", keySecret: "S3CRET", fetchImpl, timeoutMs: 20, getRetries: 0 });
  await assert.rejects(c.post("/orders", {}), (e) => e.providerCode === "timeout" && e.retryable);
});

// ----------------------------------------------------------------- adapter ----
test("setup: customer + authorisation order with token params; Checkout options exactly as Razorpay expects", async () => {
  const { rp, p } = setup();
  const { customerId } = await p.createCustomer({ name: "Agency A", email: "o@a.com", contact: "+919000090000", reference: "agency_A" });
  assert.match(customerId, /^cust_/);
  assert.deepEqual(rp.calls[0].body, { fail_existing: "0", notes: { reference: "agency_A" }, name: "Agency A", email: "o@a.com", contact: "+919000090000" });

  const expireAt = NOW + 10 * 365 * 86400000;
  const s = await p.startPaymentMethodSetup({ customerId, reference: "pm_ref1", method: "card", maxAmountMinor: 1500000, currency: "inr", expireAt, prefill: { name: "Agency A", email: "o@a.com", contact: "+919000090000" } });
  const order = rp.calls.at(-1);
  assert.equal(order.path, "/orders");
  assert.deepEqual(order.body, {
    amount: 100, currency: "INR", customer_id: customerId, method: "card", payment_capture: true, receipt: "pm_ref1",
    notes: { reference: "pm_ref1", purpose: "mandate" }, token: { max_amount: 1500000, expire_at: Math.floor(expireAt / 1000), frequency: "as_presented" },
  });
  assert.deepEqual(Object.keys(s.checkout).sort(), ["amount", "currency", "customer_id", "description", "key", "name", "notes", "order_id", "prefill", "recurring"]);
  assert.equal(s.checkout.key, rp.keyId);
  assert.equal(s.checkout.order_id, s.orderId);
  assert.equal(s.checkout.amount, 100);
  assert.equal(s.checkout.currency, "INR");
  assert.equal(s.checkout.customer_id, customerId);
  assert.equal(s.checkout.recurring, "1");
  assert.deepEqual(s.checkout.notes, { reference: "pm_ref1" });

  const em = await p.startPaymentMethodSetup({ customerId, reference: "pm_ref2", method: "emandate", maxAmountMinor: 9999900, currency: "inr", expireAt });
  assert.equal(rp.calls.at(-1).body.amount, 0, "eMandate authorises with 0");
  assert.equal(rp.calls.at(-1).body.token.frequency, undefined);
  assert.equal(em.checkout.amount, 0);
  await assert.rejects(p.startPaymentMethodSetup({ customerId, reference: "x", method: "card", maxAmountMinor: 1500000, currency: "usd" }), /INR only/);
  await assert.rejects(p.startPaymentMethodSetup({ customerId, reference: "x", method: "wallet", maxAmountMinor: 1500000, currency: "inr" }), /Unsupported payment method/);
});

test("setup completion: signature HMAC(order_id|payment_id, key_secret) verified; authorised payment captured; token details read", async () => {
  const { rp, p } = setup();
  const { customerId } = await p.createCustomer({ email: "o@a.com", contact: "+919000090000" });
  const s = await p.startPaymentMethodSetup({ customerId, reference: "pm_r", method: "card", maxAmountMinor: 1500000, currency: "inr" });
  const paid = rp.payCheckout(s.orderId, { status: "authorized" });
  // Known vector, computed independently here.
  assert.equal(paid.razorpay_signature, hmac(rp.keySecret, `${s.orderId}|${paid.razorpay_payment_id}`));
  assert.equal(p.verifyPaymentSignature(s.orderId, paid.razorpay_payment_id, paid.razorpay_signature), true);
  assert.equal(p.verifyPaymentSignature(s.orderId, paid.razorpay_payment_id, hmac("wrong", `${s.orderId}|${paid.razorpay_payment_id}`)), false);
  await assert.rejects(p.completePaymentMethodSetup({ orderId: s.orderId, paymentId: paid.razorpay_payment_id, signature: "00".repeat(32) }), (e) => e.code === "permission-denied");
  const other = await p.startPaymentMethodSetup({ customerId, reference: "pm_o", method: "card", maxAmountMinor: 1500000, currency: "inr" });
  await assert.rejects(p.completePaymentMethodSetup({ orderId: other.orderId, paymentId: paid.razorpay_payment_id, signature: hmac(rp.keySecret, `${other.orderId}|${paid.razorpay_payment_id}`) }), /another order/);

  const saved = await p.completePaymentMethodSetup({ orderId: s.orderId, paymentId: paid.razorpay_payment_id, signature: paid.razorpay_signature, customerId });
  assert.ok(rp.calls.some((c) => c.method === "POST" && c.path === `/payments/${paid.razorpay_payment_id}/capture` && c.body.amount === 100), "authorized -> captured");
  assert.match(saved.tokenId, /^token_/);
  assert.deepEqual([saved.method, saved.display.brand, saved.display.last4, saved.display.exp_month, saved.display.exp_year], ["card", "visa", "1111", 12, 2030]);
  assert.equal(saved.maxAmountMinor, 1500000);
  assert.equal(saved.status, "active");
  assert.equal(saved.authAmountMinor, 100);
  assert.equal(saved.captured, true);

  const upi = await p.startPaymentMethodSetup({ customerId, reference: "pm_u", method: "upi", maxAmountMinor: 1500000, currency: "inr" });
  const upiPaid = rp.payCheckout(upi.orderId, { method: "upi", upiDummy: true, tokenStatus: "initiated" });
  const u = await p.completePaymentMethodSetup({ orderId: upi.orderId, paymentId: upiPaid.razorpay_payment_id, signature: upiPaid.razorpay_signature });
  assert.deepEqual([u.method, u.status, u.authAmountMinor, u.display.vpa], ["upi", "pending", 0, "ga***@okhdfcbank"], "upi_dummy_payment = registered, bank confirmation pending");

  const rej = await p.startPaymentMethodSetup({ customerId, reference: "pm_x", method: "card", maxAmountMinor: 1500000, currency: "inr" });
  const rejPaid = rp.payCheckout(rej.orderId, { tokenStatus: "rejected" });
  await assert.rejects(p.completePaymentMethodSetup({ orderId: rej.orderId, paymentId: rejPaid.razorpay_payment_id, signature: rejPaid.razorpay_signature }), /did not approve/);
});

test("off-session charge: order with the attempt key as receipt, then /payments/create/recurring with the token", async () => {
  const { rp, p } = setup();
  const { customerId } = await p.createCustomer({ email: "o@a.com", contact: "+919000090000" });
  const s = await p.startPaymentMethodSetup({ customerId, reference: "pm_r", method: "card", maxAmountMinor: 1500000, currency: "inr" });
  const paid = rp.payCheckout(s.orderId);
  const saved = await p.completePaymentMethodSetup({ orderId: s.orderId, paymentId: paid.razorpay_payment_id, signature: paid.razorpay_signature });
  const orders = [];
  const r = await p.chargeOffSession({
    customerId, paymentMethod: { tokenId: saved.tokenId, method: "card", maxAmountMinor: 1500000 }, amountMinor: 970000, currency: "inr",
    reference: "rn_abc", idempotencyKey: "rn_abc_a1", description: "Starter subscription", email: "o@a.com", contact: "+919000090000",
    onOrder: async (orderId, kind) => orders.push([orderId, kind]),
  });
  assert.equal(r.status, "pending", "Razorpay debits after the pre-debit notice");
  const order = rp.calls.find((c) => c.method === "POST" && c.path === "/orders" && c.body.receipt === "rn_abc_a1");
  assert.deepEqual(order.body, { amount: 970000, currency: "INR", payment_capture: true, receipt: "rn_abc_a1", notes: { reference: "rn_abc", attempt: "rn_abc_a1" } });
  assert.deepEqual(orders, [[r.orderId, "recurring"]], "the engine learns the order before any payment exists");
  const rec = rp.calls.find((c) => c.path === "/payments/create/recurring");
  assert.deepEqual(rec.body, {
    email: "o@a.com", contact: "+919000090000", amount: 970000, currency: "INR", order_id: r.orderId, customer_id: customerId,
    token: saved.tokenId, recurring: true, description: "Starter subscription", notes: { reference: "rn_abc", attempt: "rn_abc_a1" },
  });

  // Same key again (a retry after a crash): the existing order and payment are found, nothing new is created.
  const again = await p.chargeOffSession({ customerId, paymentMethod: { tokenId: saved.tokenId, method: "card" }, amountMinor: 970000, currency: "inr", reference: "rn_abc", idempotencyKey: "rn_abc_a1" });
  assert.equal(again.paymentId, r.paymentId);
  assert.equal(rp.count("POST", "/payments/create/recurring"), 1);
  assert.equal(rp.calls.filter((c) => c.method === "POST" && c.path === "/orders" && c.body.receipt === "rn_abc_a1").length, 1);

  // Settled later: the same key now reports the outcome.
  rp.settle(r.paymentId, "captured");
  assert.equal((await p.chargeOffSession({ customerId, paymentMethod: { tokenId: saved.tokenId }, amountMinor: 970000, currency: "inr", reference: "rn_abc", idempotencyKey: "rn_abc_a1", orderId: r.orderId })).status, "succeeded");
});

test("INR 15,000 rule: card / UPI debits above the limit (or above the token max) need the customer -> requires_action + Checkout", async () => {
  const { rp, p } = setup();
  const { customerId } = await p.createCustomer({ email: "o@a.com", contact: "+919000090000" });
  const before = rp.count("POST", "/payments/create/recurring");
  const r = await p.chargeOffSession({ customerId, paymentMethod: { tokenId: "token_x", method: "card", maxAmountMinor: 5000000 }, amountMinor: 1500001, currency: "inr", reference: "rn_big", idempotencyKey: "rn_big_a1", prefill: { email: "o@a.com" } });
  assert.equal(r.status, "requires_action");
  assert.equal(r.failureCode, "authentication_required");
  assert.equal(r.checkout.order_id, r.orderId);
  assert.equal(r.checkout.amount, 1500001);
  assert.equal(r.checkout.recurring, undefined, "a plain one-time payment");
  assert.equal(rp.count("POST", "/payments/create/recurring"), before, "nothing is debited off-session");
  const atLimit = await p.chargeOffSession({ customerId, paymentMethod: { tokenId: "token_x", method: "upi", maxAmountMinor: 1000000 }, amountMinor: 1200000, currency: "inr", reference: "rn_t", idempotencyKey: "rn_t_a1" });
  assert.equal(atLimit.status, "requires_action", "above the token's own max_amount");
  assert.match(atLimit.failureMessage, /limit/);
});

test("off-session refusal by Razorpay is a failed payment, not an exception; missing token fails without calling Razorpay", async () => {
  const { rp, p } = setup();
  const { customerId } = await p.createCustomer({ email: "o@a.com", contact: "+919000090000" });
  const r = await p.chargeOffSession({ customerId, paymentMethod: { tokenId: "token_unknown", method: "card" }, amountMinor: 5000, currency: "inr", reference: "x", idempotencyKey: "x_a1", email: "o@a.com", contact: "+919000090000" });
  assert.equal(r.status, "failed");
  assert.match(r.failureMessage, /does not exist/);
  const calls = rp.calls.length;
  const none = await p.chargeOffSession({ customerId, paymentMethod: {}, amountMinor: 5000, currency: "inr", reference: "y", idempotencyKey: "y_a1" });
  assert.deepEqual([none.status, none.failureCode], ["failed", "no_payment_method"]);
  assert.equal(rp.calls.length, calls);
});

test("one-time payment: order + Checkout; confirmation checks signature, order and amount", async () => {
  const { rp, p } = setup();
  const s = await p.startOneTimePayment({ amountMinor: 50000, currency: "inr", reference: "tu_abc", receipt: "tu_abc_c1", description: "Wallet top-up", prefill: { email: "o@a.com" } });
  assert.deepEqual(rp.calls.at(-1).body, { amount: 50000, currency: "INR", payment_capture: true, receipt: "tu_abc_c1", notes: { reference: "tu_abc" } });
  assert.equal(s.checkout.recurring, undefined);
  assert.equal(s.checkout.customer_id, undefined);
  const paid = rp.payCheckout(s.orderId, { method: "upi" });
  await assert.rejects(p.confirmOneTimePayment({ orderId: s.orderId, paymentId: paid.razorpay_payment_id, signature: paid.razorpay_signature, expectedAmountMinor: 50001, currency: "inr" }), /does not match/);
  const ok = await p.confirmOneTimePayment({ orderId: s.orderId, paymentId: paid.razorpay_payment_id, signature: paid.razorpay_signature, expectedAmountMinor: 50000, currency: "inr" });
  assert.deepEqual([ok.status, ok.amountMinor, ok.currency], ["succeeded", 50000, "inr"]);
  const s2 = await p.startOneTimePayment({ amountMinor: 50000, currency: "inr", reference: "tu_2" });
  const failed = rp.payCheckout(s2.orderId, { status: "failed" });
  const f = await p.confirmOneTimePayment({ orderId: s2.orderId, paymentId: failed.razorpay_payment_id, signature: failed.razorpay_signature, expectedAmountMinor: 50000, currency: "inr" });
  assert.deepEqual([f.status, f.failureCode], ["failed", "payment_failed"]);
});

test("refund: one object argument, X-Refund-Idempotency (sanitised, >= 10 chars), normal speed; token cancel tolerates 404", async () => {
  const { rp, p } = setup();
  const s = await p.startOneTimePayment({ amountMinor: 50000, currency: "inr", reference: "tu_r" });
  const paid = rp.payCheckout(s.orderId);
  const r = await p.refund({ paymentId: paid.razorpay_payment_id, amountMinor: 20000, idempotencyKey: "rf:inv/1" });
  const call = rp.calls.at(-1);
  assert.equal(call.path, `/payments/${paid.razorpay_payment_id}/refund`);
  assert.deepEqual(call.body, { speed: "normal", notes: {}, amount: 20000 });
  assert.equal(call.headers["X-Refund-Idempotency"], "rf_inv_1__");
  assert.deepEqual([r.status, r.amountMinor], ["succeeded", 20000]);
  const again = await p.refund({ paymentId: paid.razorpay_payment_id, amountMinor: 20000, idempotencyKey: "rf:inv/1" });
  assert.equal(again.refundId, r.refundId, "same key -> same refund");
  assert.deepEqual(await p.cancelPaymentMethod({ customerId: "cust_x", tokenId: "token_missing" }), { ok: true });
});

test("webhook signature: hex HMAC-SHA256 of the raw body with the webhook secret (known vector); tampering rejected", () => {
  const { rp, p } = setup();
  const body = rp.event("payment.captured", { payment: { id: "pay_1", order_id: "order_1", amount: 100, currency: "INR", status: "captured", notes: {} } });
  const { rawBody, headers } = rp.signed(body, { eventId: "evt_123" });
  assert.equal(headers["x-razorpay-signature"], hmac(rp.webhookSecret, rawBody.toString()));
  const v = p.verifyWebhook(rawBody, headers);
  assert.equal(v.eventId, "evt_123");
  assert.equal(v.event.event, "payment.captured");
  const upper = Object.fromEntries(Object.entries(headers).map(([k, val]) => [k.toUpperCase(), val]));
  assert.equal(p.verifyWebhook(rawBody.toString(), upper).eventId, "evt_123", "header names are case-insensitive; string bodies work");
  assert.throws(() => p.verifyWebhook(Buffer.from(rawBody.toString().replace('"amount":100', '"amount":1')), headers), (e) => e.code === "permission-denied");
  assert.throws(() => p.verifyWebhook(rawBody, { ...headers, "x-razorpay-signature": hmac("other", rawBody.toString()) }), /Invalid webhook signature/);
  const noSecret = createRazorpayProvider({ keyId: rp.keyId, keySecret: rp.keySecret, client: {} });
  assert.throws(() => noSecret.verifyWebhook(rawBody, headers), (e) => e.providerCode === "provider_unavailable");
});

// --------------------------------------------------------------- normalize ----
const pay = (over = {}) => ({
  id: "pay_DESlfW9H8K9uqM", entity: "payment", amount: 970000, currency: "INR", status: "captured", order_id: "order_DESlLckIVRkHWj", invoice_id: null,
  international: false, method: "card", amount_refunded: 0, refund_status: null, captured: true, description: null, card_id: "card_1", bank: null,
  wallet: null, vpa: null, email: "gaurav.kumar@example.com", contact: "+919000090000", customer_id: "cust_1", token_id: "token_1",
  notes: { reference: "rn_abc" }, fee: 2, tax: 0, error_code: null, error_description: null, error_source: null, error_step: null, error_reason: null,
  created_at: 1567674599, ...over,
});
const envelope = (event, payload) => ({ entity: "event", account_id: "acc_BFQ7uQEaa7j2z7", event, contains: Object.keys(payload), payload, created_at: 1567674606 });

test("normalizeEvent: payment.captured / order.paid -> payment.succeeded with our reference, ids and amount", () => {
  const [e] = normalizeEvent(envelope("payment.captured", { payment: { entity: pay() } }), { eventId: "evt_1" });
  assert.deepEqual(
    [e.type, e.provider, e.eventId, e.accountId, e.reference, e.paymentId, e.orderId, e.amountMinor, e.currency, e.tokenId, e.customerId, e.method, e.occurredAt],
    ["payment.succeeded", "razorpay", "evt_1", "acc_BFQ7uQEaa7j2z7", "rn_abc", "pay_DESlfW9H8K9uqM", "order_DESlLckIVRkHWj", 970000, "inr", "token_1", "cust_1", "card", 1567674606000],
  );
  assert.equal(JSON.stringify(e).includes("gaurav"), false, "no customer details in normalized events");
  const order = { id: "order_DESlLckIVRkHWj", entity: "order", amount: 970000, amount_paid: 970000, amount_due: 0, currency: "INR", receipt: "rn_abc_a1", offer_id: null, status: "paid", attempts: 1, notes: {}, created_at: 1567674581 };
  const [o] = normalizeEvent(envelope("order.paid", { payment: { entity: pay({ notes: [] }) }, order: { entity: order } }));
  assert.deepEqual([o.type, o.reference, o.orderId], ["payment.succeeded", "rn_abc_a1", "order_DESlLckIVRkHWj"], "falls back to the order receipt");
});

test("normalizeEvent: payment.failed carries the failure; a UPI mandate registration (upi_dummy_payment) is not a failure", () => {
  const [f] = normalizeEvent(envelope("payment.failed", { payment: { entity: pay({ status: "failed", captured: false, error_code: "BAD_REQUEST_ERROR", error_description: "Payment failed", error_source: "bank", error_step: "payment_authorization", error_reason: "payment_failed" }) } }));
  assert.deepEqual([f.type, f.failure.code, f.failure.message], ["payment.failed", "payment_failed", "Payment failed"]);
  assert.deepEqual(normalizeEvent(envelope("payment.failed", { payment: { entity: pay({ status: "failed", error_reason: "upi_dummy_payment" }) } })), []);
  assert.deepEqual(normalizeEvent(envelope("payment.authorized", { payment: { entity: pay({ status: "authorized" }) } })), [], "capture follows");
});

test("normalizeEvent: refund.processed / refund.failed", () => {
  const refund = { id: "rfnd_FS8TWyPrCsa0OB", entity: "refund", amount: 50000, currency: "INR", payment_id: "pay_FPoJKWQQ8lK13n", notes: { comment: "x" }, receipt: null, acquirer_data: { arn: null }, created_at: 1597734071, batch_id: null, status: "processed", speed_processed: "normal", speed_requested: "optimum" };
  const [r] = normalizeEvent(envelope("refund.processed", { refund: { entity: refund }, payment: { entity: pay({ id: "pay_FPoJKWQQ8lK13n", status: "refunded" }) } }));
  assert.deepEqual([r.type, r.refundId, r.paymentId, r.amountMinor, r.currency], ["refund.succeeded", "rfnd_FS8TWyPrCsa0OB", "pay_FPoJKWQQ8lK13n", 50000, "inr"]);
  const [rf] = normalizeEvent(envelope("refund.failed", { refund: { entity: { ...refund, status: "failed" } }, payment: { entity: pay({ id: "pay_FPoJKWQQ8lK13n" }) } }));
  assert.equal(rf.type, "refund.failed");
  assert.deepEqual(normalizeEvent(envelope("refund.created", { refund: { entity: refund } })), []);
});

test("normalizeEvent: disputes open (created / action_required / under_review) and close (won / lost / closed)", () => {
  const dispute = (status) => ({ id: "disp_Esz7KAitoYM7PJ", entity: "dispute", payment_id: "pay_EsyWjHrfzb59eR", amount: 39000, currency: "INR", amount_deducted: status === "lost" ? 39000 : 0, reason_code: "processed_invalid_expired_card", respond_by: 1590604200, status, phase: "chargeback", created_at: 1590059211, evidence: { amount: 39000, summary: null } });
  for (const [name, status, type] of [
    ["payment.dispute.created", "open", "dispute.opened"], ["payment.dispute.action_required", "open", "dispute.opened"], ["payment.dispute.under_review", "under_review", "dispute.opened"],
    ["payment.dispute.won", "won", "dispute.closed"], ["payment.dispute.lost", "lost", "dispute.closed"], ["payment.dispute.closed", "closed", "dispute.closed"],
  ]) {
    const [d] = normalizeEvent(envelope(name, { payment: { entity: pay({ id: "pay_EsyWjHrfzb59eR" }) }, dispute: { entity: dispute(status) } }));
    assert.deepEqual([d.type, d.disputeId, d.paymentId, d.amountMinor, d.disputeStatus, d.disputeReason], [type, "disp_Esz7KAitoYM7PJ", "pay_EsyWjHrfzb59eR", 39000, status, "processed_invalid_expired_card"], name);
  }
});

test("normalizeEvent: token.confirmed -> payment_method.active; rejected / cancelled / paused -> payment_method.revoked", () => {
  const token = (status) => ({ id: "token_FHf9mmZ3Tx5nO1", entity: "token", token: "8F3V6aEGBEjnE9", bank: null, wallet: null, method: "card", card: { last4: "1111", network: "Visa" }, recurring: true, recurring_details: { status, failure_reason: status === "rejected" ? "Mandate rejected by bank" : null }, auth_type: null, mrn: null, used_at: 1582007525, created_at: 1582007525, expired_at: 1709971120, max_amount: 1500000, dcc_enabled: false });
  const [a] = normalizeEvent(envelope("token.confirmed", { token: { entity: token("confirmed") } }));
  assert.deepEqual([a.type, a.tokenId, a.tokenStatus, a.method], ["payment_method.active", "token_FHf9mmZ3Tx5nO1", "confirmed", "card"]);
  for (const st of ["rejected", "cancelled", "paused"]) {
    const [r] = normalizeEvent(envelope(`token.${st}`, { token: { entity: token(st) } }));
    assert.deepEqual([r.type, r.tokenStatus], ["payment_method.revoked", st]);
  }
  assert.equal(normalizeEvent(envelope("token.rejected", { token: { entity: token("rejected") } }))[0].failure.message, "Mandate rejected by bank");
  assert.deepEqual(normalizeEvent(envelope("subscription.charged", {})), []);
  assert.deepEqual(normalizeEvent(null), []);
});

// ---------------------------------------------------------------- registry ----
test("registry: unset provider runs the mock; in production it warns loudly (once) and reports payments as not live", () => {
  const logs = [];
  const logger = { error: (m) => logs.push(m) };
  const dev = resolveProvider({ env: {}, logger });
  assert.deepEqual([dev.name, dev.configured, dev.live, dev.warning], ["mock", true, false, undefined]);
  assert.equal(isProduction({ GCLOUD_PROJECT: "demo-nirantar" }), false);
  assert.equal(isProduction({ GCLOUD_PROJECT: "nirantarcrm", FUNCTIONS_EMULATOR: "true" }), false);
  assert.equal(isProduction({ GCLOUD_PROJECT: "nirantarcrm" }), true);
  const prod = resolveProvider({ env: { GCLOUD_PROJECT: "nirantarcrm" }, logger });
  resolveProvider({ env: { GCLOUD_PROJECT: "nirantarcrm" }, logger });
  assert.equal(prod.name, "mock");
  assert.equal(prod.capabilities.testCardsOnly, false, "today's production behaviour is kept until the owner opts in");
  assert.match(prod.warning, /not set/);
  assert.equal(logs.filter((l) => /PAYMENTS ARE NOT LIVE/.test(l)).length, 1);
  assert.deepEqual(providerInfo(prod, "usd"), { name: "mock", keyId: null, currency: "USD", live: false, mode: "mock", configured: true, warning: prod.warning });
  const strict = resolveProvider({ env: { GCLOUD_PROJECT: "nirantarcrm", BILLING_STRICT: "true" }, logger });
  assert.deepEqual([strict.name, strict.configured], ["mock", false]);
  const explicit = resolveProvider({ env: { GCLOUD_PROJECT: "nirantarcrm", BILLING_PROVIDER: "mock" }, logger });
  assert.equal(explicit.capabilities.testCardsOnly, true, "explicit mock in production: test cards only");
});

test("registry: a set-but-broken provider fails closed and never falls back to the mock", async () => {
  for (const env of [
    { BILLING_PROVIDER: "razorpay" },
    { BILLING_PROVIDER: "razorpay", RAZORPAY_KEY_ID: "not-a-key", RAZORPAY_KEY_SECRET: "s" },
    { BILLING_PROVIDER: "razorpay", RAZORPAY_KEY_ID: "rzp_test_abc" },
    { BILLING_PROVIDER: "stripe" },
    { BILLING_PROVIDER: "paypal" },
  ]) {
    const p = resolveProvider({ env: { GCLOUD_PROJECT: "nirantarcrm", ...env } });
    assert.equal(p.configured, false, JSON.stringify(env));
    assert.notEqual(p.name, "mock");
    await assert.rejects(p.chargeOffSession({ amountMinor: 100 }), (e) => e.code === "failed-precondition" && e.providerCode === "provider_unavailable");
    await assert.rejects(p.refund({ paymentId: "pay_1" }), /unavailable/);
    assert.equal(providerInfo(p).live, false);
  }
  const noSecret = resolveProvider({ env: { BILLING_PROVIDER: "razorpay", RAZORPAY_KEY_ID: "rzp_test_abc" } });
  assert.equal(noSecret.keyId, "rzp_test_abc", "the public key id is still known to the server");
  assert.equal(providerInfo(noSecret).keyId, null, "but the app is not given a key: online payments are shown as not switched on");
  assert.match(noSecret.problem, /RAZORPAY_KEY_SECRET/);
  const ok = resolveProvider({ env: { BILLING_PROVIDER: "razorpay", RAZORPAY_KEY_ID: "rzp_test_abc", RAZORPAY_KEY_SECRET: "s", RAZORPAY_WEBHOOK_SECRET: "w" } });
  assert.deepEqual([ok.name, ok.configured, ok.live, ok.mode, ok.keyId, ok.capabilities.asyncCharges], ["razorpay", true, false, "test", "rzp_test_abc", true]);
  assert.equal(resolveProvider({ env: { BILLING_PROVIDER: "razorpay", RAZORPAY_KEY_ID: "rzp_live_abc", RAZORPAY_KEY_SECRET: "s" } }).live, true);
});

test("registry: Razorpay secrets are declared and bound only when BILLING_PROVIDER=razorpay at deploy time", () => {
  const saved = process.env.BILLING_PROVIDER;
  try {
    delete process.env.BILLING_PROVIDER;
    assert.deepEqual(billingSecretOptions(), {});
    assert.deepEqual(billingSecretOptions({ webhook: true }), {});
    process.env.BILLING_PROVIDER = "razorpay";
    assert.deepEqual(billingSecretOptions().secrets.map((s) => s.name), ["RAZORPAY_KEY_SECRET"]);
    assert.deepEqual(billingSecretOptions({ webhook: true }).secrets.map((s) => s.name), ["RAZORPAY_KEY_SECRET", "RAZORPAY_WEBHOOK_SECRET"]);
  } finally {
    if (saved === undefined) delete process.env.BILLING_PROVIDER;
    else process.env.BILLING_PROVIDER = saved;
  }
});

test("legacy adapter (B6): refund takes one object and reaches the old provider as { chargeId, amount }", async () => {
  const seen = [];
  const legacy = { ...mock, name: "stripe", refund: async (args) => { seen.push(args); return { ok: true, id: "re_1" }; } };
  const p = asPaymentProvider(legacy);
  const r = await p.refund({ paymentId: "pi_123", amountMinor: 500, idempotencyKey: "rf_x_1" });
  assert.deepEqual(seen, [{ chargeId: "pi_123", amount: 500, idempotencyKey: "rf_x_1" }]);
  assert.deepEqual([r.refundId, r.status], ["re_1", "succeeded"]);
  const m = asPaymentProvider(mock);
  assert.equal((await m.refund({ paymentId: "" })).status, "failed", "the mock no longer pretends to refund nothing");
  assert.equal(asPaymentProvider(p), p, "a PaymentProvider is used as is");
});
