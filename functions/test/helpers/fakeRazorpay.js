/**
 * A stateful fake of the Razorpay REST API at the fetch level, for the Razorpay adapter and billing engine tests.
 * Entity shapes follow Razorpay's docs (orders, payments, customers, tokens, refunds, webhook envelopes).
 *
 *   const rp = fakeRazorpay();
 *   const provider = createRazorpayProvider({ keyId: rp.keyId, keySecret: rp.keySecret, webhookSecret: rp.webhookSecret,
 *                                             client: createRazorpayClient({ ..., fetchImpl: rp.fetch, sleep: async () => {} }) });
 *   const paid = rp.payCheckout(orderId)            -> { razorpay_payment_id, razorpay_order_id, razorpay_signature }
 *   const body = rp.settle(paymentId, "captured")   -> payment.captured webhook body
 *   const { rawBody, headers } = rp.signed(body)    -> what Razorpay POSTs
 *
 * rp.calls lists every request ({ method, path, query, body, headers }); rp.failNext(fn) injects a response.
 */
const crypto = require("node:crypto");

function fakeRazorpay({ keyId = "rzp_test_Fake123", keySecret = "fake_key_secret", webhookSecret = "fake_webhook_secret", now = () => Date.UTC(2026, 10, 1) } = {}) {
  const st = { orders: new Map(), payments: new Map(), customers: new Map(), tokens: new Map(), refunds: new Map(), refundKeys: new Map() };
  const calls = [];
  let n = 0;
  let injector = null;
  const id = (p) => `${p}_${String(++n).padStart(8, "0")}FAKE`;
  const ts = () => Math.floor(now() / 1000);
  const res = (status, obj) => ({ ok: status >= 200 && status < 300, status, text: async () => JSON.stringify(obj) });
  const err = (status, description, reason = "input_validation_failed", code = "BAD_REQUEST_ERROR") => res(status, { error: { code, description, source: "business", step: "payment_initiation", reason, metadata: {} } });
  const clone = (o) => JSON.parse(JSON.stringify(o));

  async function fetchImpl(url, init = {}) {
    const u = new URL(url);
    const path = u.pathname.replace(/^\/v1/, "");
    const method = init.method || "GET";
    const body = init.body ? JSON.parse(init.body) : null;
    calls.push({ method, path, query: Object.fromEntries(u.searchParams), body, headers: { ...(init.headers || {}) } });
    if (injector) {
      const r = injector({ method, path, body });
      if (r) return typeof r === "function" ? r() : r;
    }
    const auth = init.headers?.Authorization || "";
    if (auth !== `Basic ${Buffer.from(`${keyId}:${keySecret}`).toString("base64")}`) return err(401, "The api key provided is invalid", null, "BAD_REQUEST_ERROR");
    let m;
    if (method === "POST" && path === "/customers") {
      const existing = [...st.customers.values()].find((c) => c.email === body.email && c.contact === body.contact && body.fail_existing === "0");
      if (existing) return res(200, existing);
      const c = { id: id("cust"), entity: "customer", name: body.name || null, email: body.email || null, contact: body.contact || null, gstin: null, notes: body.notes || {}, created_at: ts() };
      st.customers.set(c.id, c);
      return res(200, c);
    }
    if (method === "GET" && (m = path.match(/^\/customers\/([^/]+)$/))) return st.customers.has(m[1]) ? res(200, st.customers.get(m[1])) : err(400, "The id provided does not exist");
    if (method === "POST" && path === "/orders") {
      if (!Number.isInteger(body.amount)) return err(400, "The amount must be an integer.");
      if (body.receipt && body.receipt.length > 40) return err(400, "The receipt may not be greater than 40 characters.");
      if (body.token && body.amount > body.token.max_amount) return err(400, "Order amount exceeds the token max amount.");
      const o = {
        id: id("order"), entity: "order", amount: body.amount, amount_paid: 0, amount_due: body.amount, currency: body.currency, receipt: body.receipt || null,
        offer_id: null, status: "created", attempts: 0, notes: body.notes || {}, created_at: ts(), customer_id: body.customer_id || null,
        method: body.method || null, token: body.token || null, payment_capture: body.payment_capture,
      };
      st.orders.set(o.id, o);
      return res(200, o);
    }
    if (method === "GET" && path === "/orders") {
      const items = [...st.orders.values()].filter((o) => !u.searchParams.get("receipt") || o.receipt === u.searchParams.get("receipt"));
      return res(200, { entity: "collection", count: items.length, items });
    }
    if (method === "GET" && (m = path.match(/^\/orders\/([^/]+)\/payments$/))) {
      const items = [...st.payments.values()].filter((p) => p.order_id === m[1]);
      return res(200, { entity: "collection", count: items.length, items });
    }
    if (method === "GET" && (m = path.match(/^\/orders\/([^/]+)$/))) return st.orders.has(m[1]) ? res(200, st.orders.get(m[1])) : err(400, "The id provided does not exist");
    if (method === "POST" && path === "/payments/create/recurring") {
      const o = st.orders.get(body.order_id);
      if (!o) return err(400, "The order id provided does not exist");
      if (o.amount !== body.amount) return err(400, "Amount should be same as the order amount.");
      const t = st.tokens.get(body.token);
      if (!t || t.customer_id !== body.customer_id) return err(400, "The token id provided does not exist");
      if (t.recurring_details.status !== "confirmed") return err(400, "Token is not confirmed", "token_not_confirmed");
      if (body.amount > t.max_amount) return err(400, "Amount exceeds maximum amount allowed");
      if (!body.email || !body.contact) return err(400, "The contact field is required.");
      const p = payment({ order: o, status: "created", method: t.method, token: t, customer: body.customer_id, notes: body.notes, recurring: true });
      o.attempts += 1;
      o.status = "attempted";
      return res(200, { razorpay_payment_id: p.id, razorpay_order_id: o.id, razorpay_signature: sign(o.id, p.id) });
    }
    if (method === "GET" && (m = path.match(/^\/payments\/([^/]+)$/))) return st.payments.has(m[1]) ? res(200, st.payments.get(m[1])) : err(400, "The id provided does not exist");
    if (method === "POST" && (m = path.match(/^\/payments\/([^/]+)\/capture$/))) {
      const p = st.payments.get(m[1]);
      if (!p) return err(400, "The id provided does not exist");
      if (p.status !== "authorized") return err(400, "This payment has already been captured");
      capture(p);
      return res(200, p);
    }
    if (method === "POST" && (m = path.match(/^\/payments\/([^/]+)\/refund$/))) {
      const p = st.payments.get(m[1]);
      if (!p) return err(400, "The id provided does not exist");
      const key = init.headers?.["X-Refund-Idempotency"];
      if (key && st.refundKeys.has(key)) return res(200, st.refunds.get(st.refundKeys.get(key)));
      if (p.status !== "captured" && p.status !== "refunded") return err(400, "The payment status should be captured for action to be taken.");
      const amount = body.amount ?? p.amount - p.amount_refunded;
      if (amount > p.amount - p.amount_refunded) return err(400, "The refund amount provided is greater than amount captured.");
      const r = { id: id("rfnd"), entity: "refund", amount, currency: p.currency, payment_id: p.id, notes: body.notes || {}, receipt: null, acquirer_data: { arn: null }, created_at: ts(), batch_id: null, status: "processed", speed_processed: "normal", speed_requested: body.speed || "normal" };
      p.amount_refunded += amount;
      p.refund_status = p.amount_refunded >= p.amount ? "full" : "partial";
      if (p.refund_status === "full") p.status = "refunded";
      st.refunds.set(r.id, r);
      if (key) st.refundKeys.set(key, r.id);
      return res(200, r);
    }
    if ((m = path.match(/^\/customers\/([^/]+)\/tokens\/([^/]+)$/))) {
      const t = st.tokens.get(m[2]);
      if (!t || t.customer_id !== m[1]) return err(400, "The id provided does not exist");
      if (method === "DELETE") { st.tokens.delete(m[2]); return res(200, { deleted: true }); }
      const { customer_id: _c, ...entity } = t;
      return res(200, entity);
    }
    return err(400, `The requested URL was not found on the server. (${method} ${path})`);
  }

  function sign(orderId, paymentId) {
    return crypto.createHmac("sha256", keySecret).update(`${orderId}|${paymentId}`).digest("hex");
  }

  function payment({ order, status, method = "card", token = null, customer = null, notes = null, recurring = false, errorReason = null }) {
    const p = {
      id: id("pay"), entity: "payment", amount: order.amount, currency: order.currency, status, order_id: order.id, invoice_id: null, international: false,
      method, amount_refunded: 0, refund_status: null, captured: status === "captured", description: null,
      card_id: method === "card" ? id("card") : null, bank: method === "emandate" ? "HDFC" : null, wallet: null, vpa: method === "upi" ? "gaurav@okhdfc" : null,
      email: "gaurav.kumar@example.com", contact: "+919000090000", customer_id: customer || order.customer_id || null, token_id: token ? token.id : null,
      notes: notes || order.notes || {}, fee: null, tax: null, error_code: null, error_description: null, error_source: null, error_step: null,
      error_reason: errorReason, created_at: ts(), recurring,
    };
    st.payments.set(p.id, p);
    return p;
  }

  function capture(p) {
    p.status = "captured";
    p.captured = true;
    p.fee = Math.round(p.amount * 0.02);
    p.tax = Math.round(p.fee * 0.18);
    const o = st.orders.get(p.order_id);
    if (o) { o.status = "paid"; o.amount_paid = o.amount; o.amount_due = 0; }
  }

  /**
   * The customer completes Checkout for `orderId`. With a token order (mandate setup) a token is registered.
   * opts: { method, status: "captured" | "authorized" | "failed", tokenStatus, upiDummy }
   */
  function payCheckout(orderId, { method, status = "captured", tokenStatus = "confirmed", upiDummy = false } = {}) {
    const o = st.orders.get(orderId);
    if (!o) throw new Error(`no order ${orderId}`);
    const m = method || o.method || "card";
    let token = null;
    if (o.token) {
      token = {
        id: id("token"), entity: "token", token: crypto.randomBytes(7).toString("hex"), bank: m === "emandate" ? "HDFC" : null, wallet: null, method: m,
        ...(m === "card" ? { card: { entity: "card", name: "Gaurav Kumar", last4: "1111", network: "Visa", type: "debit", issuer: "HDFC", international: false, emi: false, sub_type: "consumer", expiry_month: 12, expiry_year: 2030, flows: { recurring: true } } } : {}),
        ...(m === "upi" ? { vpa: { username: "gaurav.kumar", handle: "okhdfcbank", name: "Gaurav Kumar" } } : {}),
        ...(m === "emandate" ? { bank_details: { beneficiary_name: "Gaurav Kumar", account_number: "1121431121541121", ifsc: "HDFC0000001", account_type: "savings" } } : {}),
        recurring: true, recurring_details: { status: tokenStatus, failure_reason: null }, auth_type: m === "emandate" ? "netbanking" : null, mrn: null,
        used_at: ts(), created_at: ts(), expired_at: o.token.expire_at, max_amount: o.token.max_amount, dcc_enabled: false,
        customer_id: o.customer_id,
      };
      st.tokens.set(token.id, token);
    }
    const p = payment({ order: o, status: upiDummy ? "failed" : status === "captured" ? "authorized" : status, method: m, token, customer: o.customer_id, errorReason: upiDummy ? "upi_dummy_payment" : null });
    if (upiDummy) { p.error_code = "BAD_REQUEST_ERROR"; p.error_description = "Mandate registered"; }
    if (status === "captured" && !upiDummy) capture(p);
    if (status === "failed") { p.error_code = "BAD_REQUEST_ERROR"; p.error_description = "Payment failed"; p.error_reason = "payment_failed"; }
    o.attempts += 1;
    return { razorpay_payment_id: p.id, razorpay_order_id: o.id, razorpay_signature: sign(o.id, p.id) };
  }

  /** The bank answers a created / authorized payment. Returns the matching webhook body. */
  function settle(paymentId, outcome = "captured", { reason = "payment_failed", description = "Payment failed" } = {}) {
    const p = st.payments.get(paymentId);
    if (outcome === "captured") capture(p);
    else { p.status = "failed"; p.error_code = "BAD_REQUEST_ERROR"; p.error_description = description; p.error_reason = reason; p.error_source = "customer"; p.error_step = "payment_debit_request"; }
    return event(outcome === "captured" ? "payment.captured" : "payment.failed", { payment: clone(p) });
  }

  function event(name, entities) {
    const payload = {};
    for (const [k, v] of Object.entries(entities)) payload[k] = { entity: v };
    return { entity: "event", account_id: "acc_BFQ7uQEaa7j2z7", event: name, contains: Object.keys(entities), payload, created_at: ts() };
  }

  let eventSeq = 0;
  /** What Razorpay POSTs: raw JSON body, signature over the raw body, unique event id. */
  function signed(body, { eventId = `evt_${String(++eventSeq).padStart(6, "0")}`, secret = webhookSecret } = {}) {
    const rawBody = Buffer.from(JSON.stringify(body));
    return { rawBody, headers: { "content-type": "application/json", "x-razorpay-signature": crypto.createHmac("sha256", secret).update(rawBody).digest("hex"), "x-razorpay-event-id": eventId } };
  }

  return {
    keyId, keySecret, webhookSecret, fetch: fetchImpl, calls, state: st, sign, payCheckout, settle, event, signed, payment, capture,
    failNext(fn) { injector = fn; },
    clearFail() { injector = null; },
    count: (method, re) => calls.filter((c) => c.method === method && (typeof re === "string" ? c.path === re : re.test(c.path))).length,
  };
}

module.exports = { fakeRazorpay };
