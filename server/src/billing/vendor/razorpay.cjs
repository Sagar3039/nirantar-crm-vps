/**
 * Razorpay adapter (BILLING_PROVIDER=razorpay). Implements the PaymentProvider interface in ./types.js with
 * Razorpay Orders, Checkout, Recurring Payments (tokens: cards, UPI AutoPay, eMandate), Refunds and Webhooks.
 *
 * Flows (Razorpay docs, recurring payments):
 *   save a method   POST /customers -> POST /orders { method, customer_id, token: { max_amount, expire_at, frequency } }
 *                   -> Checkout { order_id, customer_id, recurring: "1" } -> verify signature -> GET /payments/:id
 *                   -> (capture) -> GET /customers/:cust/tokens/:token
 *   pay now         POST /orders -> Checkout -> verify HMAC(order_id|payment_id, key_secret) -> GET /payments/:id
 *   charge later    POST /orders { receipt: <attempt key> } -> POST /payments/create/recurring { token } -> "pending":
 *                   Razorpay sends the pre-debit notice and debits ~36 h later; payment.captured / payment.failed
 *                   webhooks carry the outcome. Above INR 15,000 on cards / UPI (or above the token's max_amount)
 *                   the customer must authenticate: we return "requires_action" with a Checkout payload instead.
 *   refund          POST /payments/:id/refund { amount, speed: "normal" } with X-Refund-Idempotency
 *   webhooks        X-Razorpay-Signature = hex HMAC-SHA256(raw body, webhook secret); x-razorpay-event-id
 *
 * Every call accepts `account` (sub-merchant id) for Partner Auth (X-Razorpay-Account); unused at level 1.
 * Nothing here logs request bodies, customer details or secrets.
 */
const { BRAND } = require("../../lib/brand.cjs"); // VPS: product name
const crypto = require("node:crypto");
const { createRazorpayClient } = require("./razorpayClient.cjs");
const { ProviderError, INR_MANDATE_AUTH_LIMIT_MINOR } = require("./providerTypes.cjs");

const METHODS = ["card", "upi", "emandate"];
const FREQUENCIES = ["daily", "weekly", "fortnightly", "bimonthly", "monthly", "quarterly", "half_yearly", "yearly", "as_presented"];
const DAY = 86400000;

const str = (v, n = 255) => String(v ?? "").slice(0, n);
const lower = (v) => (v ? String(v).toLowerCase() : null);
/** Razorpay receipts are at most 40 characters. */
const receiptOf = (key) => str(key, 40);
/** Notes: at most 15 pairs, 256 characters each, string values. */
function cleanNotes(notes = {}) {
  const out = {};
  for (const [k, v] of Object.entries(notes || {}).slice(0, 15)) if (v !== undefined && v !== null && v !== "") out[str(k, 40)] = str(v, 256);
  return out;
}
function cleanPrefill(p = {}) {
  const out = {};
  if (p.name) out.name = str(p.name, 100);
  if (p.email) out.email = str(p.email, 200);
  if (p.contact) out.contact = str(p.contact, 20);
  return out;
}
const safeEqualHex = (a, b) => {
  const x = Buffer.from(/^[a-f0-9]+$/i.test(String(a || "")) ? String(a) : "", "hex");
  const y = Buffer.from(/^[a-f0-9]+$/i.test(String(b || "")) ? String(b) : "", "hex");
  return x.length > 0 && x.length === y.length && crypto.timingSafeEqual(x, y);
};
const hmacHex = (secret, data) => crypto.createHmac("sha256", secret).update(data).digest("hex");
const header = (headers, name) => {
  if (!headers) return null;
  if (typeof headers.get === "function") return headers.get(name);
  const k = Object.keys(headers).find((h) => h.toLowerCase() === name.toLowerCase());
  const v = k ? headers[k] : null;
  return Array.isArray(v) ? v[0] : v;
};

/** Payment entity -> charge status. */
function paymentStatus(p) {
  if (!p) return "pending";
  if (p.status === "captured" || p.status === "refunded") return "succeeded";
  if (p.status === "failed") return "failed";
  return "pending"; // created, authorized (capture follows)
}
const paymentFailure = (p) => (p && p.status === "failed"
  ? { code: p.error_reason || p.error_code || "payment_failed", message: str(p.error_description || "The payment failed.", 300), reason: p.error_reason || null }
  : null);

// ---- Reconciliation listings (billing/reconcile.js) - read-only; ids, amounts and statuses only, no contact data. ----
const secs = (ms) => (Number.isFinite(Number(ms)) ? Math.floor(Number(ms) / 1000) : undefined);
const pageCount = (n) => Math.min(Math.max(Number(n) || 100, 1), 100); // Razorpay: count <= 100
function paymentSummary(p) {
  return {
    paymentId: p.id, orderId: p.order_id || null, status: paymentStatus(p), rawStatus: p.status || null, captured: Boolean(p.captured),
    amountMinor: p.amount ?? null, amountRefundedMinor: p.amount_refunded || 0, currency: lower(p.currency), method: p.method || null,
    reference: p.notes?.reference || null, createdAt: p.created_at ? p.created_at * 1000 : null, failure: paymentFailure(p),
  };
}
function refundSummary(r) {
  return {
    refundId: r.id, paymentId: r.payment_id || null, amountMinor: r.amount ?? null, currency: lower(r.currency),
    status: r.status === "processed" ? "succeeded" : r.status === "failed" ? "failed" : "pending", createdAt: r.created_at ? r.created_at * 1000 : null,
  };
}
// ---- end of reconciliation listings ----

function maskVpa(vpa) {
  if (!vpa) return null;
  const user = vpa.username || String(vpa).split("@")[0] || "";
  const handle = vpa.handle || String(vpa).split("@")[1] || "";
  return `${user.slice(0, 2)}***@${handle}`;
}

/** Token entity -> display info (never the full card / account number). */
function tokenDisplay(t = {}) {
  if (t.method === "card" && t.card) {
    const brand = lower(t.card.network) || "card";
    return {
      brand, last4: str(t.card.last4, 4), exp_month: Number(t.card.expiry_month) || null, exp_year: Number(t.card.expiry_year) || null,
      issuer: t.card.issuer || null, type: t.card.type || null, label: `${brand.toUpperCase()} •••• ${str(t.card.last4, 4)}`,
    };
  }
  if (t.method === "upi") {
    const vpa = maskVpa(t.vpa);
    return { brand: "upi", last4: "", vpa, label: `UPI ${vpa || "AutoPay"}` };
  }
  const acct = t.bank_details?.account_number ? String(t.bank_details.account_number).slice(-4) : "";
  return { brand: t.method || "emandate", last4: acct, bank: t.bank || t.bank_details?.ifsc?.slice(0, 4) || null, label: `${t.bank || "Bank"} mandate${acct ? ` •••• ${acct}` : ""}` };
}

function createRazorpayProvider({
  keyId,
  keySecret,
  webhookSecret = null,
  client = null,
  fetchImpl,
  clock = () => Date.now(),
  merchantName = BRAND.name, // VPS: product name
  authLimitMinor = INR_MANDATE_AUTH_LIMIT_MINOR,
} = {}) {
  const api = client || createRazorpayClient({ keyId, keySecret, fetchImpl });
  const live = String(keyId || "").startsWith("rzp_live_");

  function verifyPaymentSignature(orderId, paymentId, signature) {
    if (!orderId || !paymentId || !signature) return false;
    return safeEqualHex(hmacHex(keySecret, `${orderId}|${paymentId}`), signature);
  }

  function checkoutFor({ order, amountMinor, currency, description, customerId, recurring, prefill, reference }) {
    const c = {
      key: keyId,
      order_id: order.id,
      amount: amountMinor,
      currency: String(currency || "INR").toUpperCase(),
      name: merchantName,
      description: str(description || merchantName, 255),
      prefill: cleanPrefill(prefill),
      notes: cleanNotes({ reference }),
    };
    if (customerId) c.customer_id = customerId;
    if (recurring) c.recurring = "1";
    return c;
  }

  const assertInr = (currency) => {
    if (String(currency || "").toLowerCase() !== "inr") {
      throw new ProviderError(`Razorpay recurring payments support INR only (got ${String(currency || "none").toUpperCase()}).`, { providerCode: "currency_not_supported" });
    }
  };

  async function fetchPayment({ paymentId, account }) {
    const p = await api.get(`/payments/${encodeURIComponent(paymentId)}`, { account });
    return {
      status: paymentStatus(p), rawStatus: p.status, paymentId: p.id, orderId: p.order_id || null, amountMinor: p.amount ?? null,
      currency: lower(p.currency), failure: paymentFailure(p), method: p.method || null, tokenId: p.token_id || null,
      customerId: p.customer_id || null, reference: p.notes?.reference || null, captured: Boolean(p.captured),
      amountRefundedMinor: p.amount_refunded || 0,
    };
  }

  /** Captures an authorized payment (no-op when auto-capture already did). */
  async function ensureCaptured(p, account) {
    if (p.status !== "authorized") return p;
    try {
      return await api.post(`/payments/${encodeURIComponent(p.id)}/capture`, { amount: p.amount, currency: p.currency }, { account });
    } catch (err) {
      const again = await api.get(`/payments/${encodeURIComponent(p.id)}`, { account }); // captured meanwhile (auto-capture)?
      if (again.status === "captured") return again;
      throw err;
    }
  }

  return {
    name: "razorpay",
    configured: true,
    live,
    mode: live ? "live" : "test",
    keyId,
    capabilities: {
      currencies: ["inr"],
      defaultCurrency: "inr",
      methods: METHODS,
      offSessionCharges: true,
      asyncCharges: true,
      hostedCheckout: true,
      eagerCustomer: false,
      serverCardForm: null,
      testCardsOnly: false,
      mandateAuthLimitMinor: authLimitMinor,
      preDebitNotice: "provider",
      partialRefunds: true,
      disputes: true,
      partnerAccounts: true,
    },
    verifyPaymentSignature,
    fetchPayment,

    // ---- Reconciliation (billing/reconcile.js): one page per call (`from` / `to` epoch ms); the caller paces pages.
    async listPayments({ from, to, count = 100, skip = 0, account } = {}) {
      const r = await api.get("/payments", { query: { from: secs(from), to: secs(to), count: pageCount(count), skip: Math.max(Number(skip) || 0, 0) }, account });
      return { items: (r?.items || []).map(paymentSummary) };
    },
    async listRefunds({ from, to, count = 100, skip = 0, account } = {}) {
      const r = await api.get("/refunds", { query: { from: secs(from), to: secs(to), count: pageCount(count), skip: Math.max(Number(skip) || 0, 0) }, account });
      return { items: (r?.items || []).map(refundSummary) };
    },
    async fetchOrderPayments({ orderId, account } = {}) {
      const r = await api.get(`/orders/${encodeURIComponent(orderId)}/payments`, { account });
      return (r?.items || []).map(paymentSummary);
    },
    // ---- end of reconciliation methods ----

    async createCustomer({ name, email, contact, reference, account } = {}) {
      const body = { fail_existing: "0", notes: cleanNotes({ reference }) };
      if (name && String(name).trim().length >= 3) body.name = str(String(name).trim(), 50);
      if (email) body.email = str(email, 100);
      if (contact) body.contact = str(contact, 20);
      const c = await api.post("/customers", body, { account });
      return { customerId: c.id };
    },

    async startPaymentMethodSetup({ customerId, reference, method = "card", maxAmountMinor, currency = "inr", frequency = "as_presented", expireAt, description, prefill, account } = {}) {
      assertInr(currency);
      if (!METHODS.includes(method)) throw new ProviderError(`Unsupported payment method "${method}". Use card, upi or emandate.`, { code: "invalid-argument" });
      if (!customerId) throw new ProviderError("A Razorpay customer is required to save a payment method.", { code: "invalid-argument" });
      if (!(Number.isSafeInteger(maxAmountMinor) && maxAmountMinor >= 100)) throw new ProviderError("Mandate maximum amount must be at least INR 1.", { code: "invalid-argument" });
      const freq = FREQUENCIES.includes(frequency) ? frequency : "as_presented";
      const amount = method === "emandate" ? 0 : 100; // eMandate authorises with 0; cards / UPI with INR 1 (refunded)
      const token = { max_amount: maxAmountMinor, expire_at: Math.floor((expireAt || clock() + 10 * 365 * DAY) / 1000) };
      if (method !== "emandate") token.frequency = method === "card" && !["weekly", "monthly", "yearly", "as_presented"].includes(freq) ? "as_presented" : freq;
      const order = await api.post("/orders", {
        amount, currency: "INR", customer_id: customerId, method, payment_capture: true,
        receipt: receiptOf(reference), notes: cleanNotes({ reference, purpose: "mandate" }), token,
      }, { account });
      return {
        orderId: order.id,
        amountMinor: amount,
        checkout: checkoutFor({ order, amountMinor: amount, currency: "INR", description: description || "Save a payment method for automatic payments", customerId, recurring: true, prefill, reference }),
      };
    },

    async completePaymentMethodSetup({ orderId, paymentId, signature, customerId = null, verified = false, account } = {}) {
      if (!verified && !verifyPaymentSignature(orderId, paymentId, signature)) {
        throw new ProviderError("The payment could not be verified. Please try again.", { code: "permission-denied", providerCode: "invalid_signature" });
      }
      let p = await api.get(`/payments/${encodeURIComponent(paymentId)}`, { account });
      if (p.order_id !== orderId) throw new ProviderError("This payment belongs to another order.", { code: "permission-denied", providerCode: "order_mismatch" });
      if (customerId && p.customer_id && p.customer_id !== customerId) throw new ProviderError("This payment belongs to another customer.", { code: "permission-denied", providerCode: "customer_mismatch" });
      const dummyUpi = p.status === "failed" && p.error_reason === "upi_dummy_payment"; // Razorpay: a successful UPI registration
      if (p.status === "failed" && !dummyUpi) {
        throw new ProviderError(str(p.error_description || "The bank declined the authorisation.", 300), { providerCode: p.error_reason || p.error_code || "authorisation_failed" });
      }
      if (p.status === "authorized" && p.amount > 0) p = await ensureCaptured(p, account);
      if (!p.token_id) throw new ProviderError("The bank has not registered the payment method yet. Try again in a few minutes.", { code: "unavailable", providerCode: "token_missing", retryable: true });
      const cust = p.customer_id || customerId;
      const t = await api.get(`/customers/${encodeURIComponent(cust)}/tokens/${encodeURIComponent(p.token_id)}`, { account });
      const rs = t.recurring_details?.status || (t.recurring ? "confirmed" : "initiated");
      if (["rejected", "cancelled", "paused"].includes(rs)) {
        throw new ProviderError(`The bank did not approve automatic payments${t.recurring_details?.failure_reason ? `: ${str(t.recurring_details.failure_reason, 200)}` : "."}`, { providerCode: `token_${rs}` });
      }
      return {
        tokenId: t.id || p.token_id,
        customerId: cust,
        method: t.method || p.method,
        display: tokenDisplay(t),
        maxAmountMinor: Number.isSafeInteger(t.max_amount) ? t.max_amount : null,
        expiresAt: t.expired_at ? t.expired_at * 1000 : null,
        status: rs === "confirmed" ? "active" : "pending",
        paymentId: p.id,
        orderId,
        authAmountMinor: dummyUpi ? 0 : p.amount || 0,
        captured: p.status === "captured",
        email: p.email || null,
        contact: p.contact || null,
      };
    },

    async startOneTimePayment({ customerId = null, amountMinor, currency = "inr", reference, receipt = null, description, prefill, account } = {}) {
      assertInr(currency);
      if (!(Number.isSafeInteger(amountMinor) && amountMinor >= 100)) throw new ProviderError("The amount must be at least INR 1.", { code: "invalid-argument" });
      const order = await api.post("/orders", {
        amount: amountMinor, currency: "INR", payment_capture: true, receipt: receiptOf(receipt || reference), notes: cleanNotes({ reference }),
      }, { account });
      return { orderId: order.id, checkout: checkoutFor({ order, amountMinor, currency: "INR", description, customerId, recurring: false, prefill, reference }) };
    },

    async confirmOneTimePayment({ orderId, paymentId, signature, expectedAmountMinor, currency = "inr", verified = false, account } = {}) {
      if (!verified && !verifyPaymentSignature(orderId, paymentId, signature)) {
        throw new ProviderError("The payment could not be verified. Please try again.", { code: "permission-denied", providerCode: "invalid_signature" });
      }
      let p = await api.get(`/payments/${encodeURIComponent(paymentId)}`, { account });
      if (p.order_id !== orderId) throw new ProviderError("This payment belongs to another order.", { code: "permission-denied", providerCode: "order_mismatch" });
      if (Number.isSafeInteger(expectedAmountMinor) && p.amount !== expectedAmountMinor) {
        throw new ProviderError("The amount paid does not match the amount due.", { code: "failed-precondition", providerCode: "amount_mismatch" });
      }
      if (lower(p.currency) !== String(currency).toLowerCase()) throw new ProviderError("The payment currency does not match.", { providerCode: "currency_mismatch" });
      if (p.status === "authorized") p = await ensureCaptured(p, account);
      const status = paymentStatus(p);
      const f = paymentFailure(p);
      return { status, paymentId: p.id, orderId, amountMinor: p.amount, currency: lower(p.currency), failureCode: f?.code || null, failureMessage: f?.message || null, method: p.method || null };
    },

    async chargeOffSession({ customerId, paymentMethod = {}, amountMinor, currency = "inr", reference, idempotencyKey, description, email, contact, orderId = null, onOrder, prefill, account } = {}) {
      assertInr(currency);
      if (!(Number.isSafeInteger(amountMinor) && amountMinor >= 100)) throw new ProviderError("The amount must be at least INR 1.", { code: "invalid-argument" });
      const key = receiptOf(idempotencyKey || reference);
      const tokenId = paymentMethod.tokenId || paymentMethod.provider_id;
      const method = paymentMethod.method || "card";
      const maxAmount = Number(paymentMethod.maxAmountMinor ?? paymentMethod.max_amount_minor) || null;
      const limit = Math.min(["card", "upi"].includes(method) ? authLimitMinor : Infinity, maxAmount || Infinity);
      if (amountMinor > limit) {
        // RBI: a recurring debit above the limit needs the customer's additional authentication -> pay on-session.
        const order = await api.post("/orders", { amount: amountMinor, currency: "INR", payment_capture: true, receipt: receiptOf(`${key}_p`), notes: cleanNotes({ reference, attempt: key }) }, { account });
        if (onOrder) await onOrder(order.id, "checkout");
        return {
          status: "requires_action", paymentId: null, orderId: order.id, failureCode: "authentication_required",
          failureMessage: amountMinor > maxAmount && maxAmount ? "This amount is above your saved payment method's limit, so it needs your approval." : "Automatic payments above INR 15,000 need your approval (RBI rule).",
          checkout: checkoutFor({ order, amountMinor, currency: "INR", description, customerId, recurring: false, prefill, reference }),
        };
      }
      if (!tokenId || !customerId) return { status: "failed", paymentId: null, orderId: null, failureCode: "no_payment_method", failureMessage: "No payment method on file." };

      // Resume an attempt that may already have reached Razorpay (same idempotency key = same order).
      let order = null;
      if (orderId) order = await api.get(`/orders/${encodeURIComponent(orderId)}`, { account });
      else {
        const found = await api.get("/orders", { query: { receipt: key, count: 10 }, account });
        order = (found?.items || []).find((o) => o.receipt === key) || null;
      }
      if (order) {
        if (order.amount !== amountMinor) throw new ProviderError("An earlier attempt with this key charged a different amount.", { providerCode: "idempotency_conflict" });
        if (onOrder) await onOrder(order.id, "recurring");
        const pays = (await api.get(`/orders/${encodeURIComponent(order.id)}/payments`, { account }))?.items || [];
        const current = pays.find((x) => x.status !== "failed") || pays[pays.length - 1];
        if (current) {
          const f = paymentFailure(current);
          return { status: paymentStatus(current), paymentId: current.id, orderId: order.id, failureCode: f?.code || null, failureMessage: f?.message || null };
        }
      } else {
        order = await api.post("/orders", {
          amount: amountMinor, currency: "INR", payment_capture: true, receipt: key, notes: cleanNotes({ reference, attempt: key }),
        }, { account });
        if (onOrder) await onOrder(order.id, "recurring");
      }

      let em = paymentMethod.email || email;
      let ct = paymentMethod.contact || contact;
      if (!em || !ct) {
        const c = await api.get(`/customers/${encodeURIComponent(customerId)}`, { account }).catch(() => ({}));
        em = em || c.email; ct = ct || c.contact;
      }
      let created;
      try {
        created = await api.post("/payments/create/recurring", {
          email: em || undefined, contact: ct || undefined, amount: amountMinor, currency: "INR", order_id: order.id,
          customer_id: customerId, token: tokenId, recurring: true, description: str(description || "", 255) || undefined,
          notes: cleanNotes({ reference, attempt: key }),
        }, { account });
      } catch (err) {
        // Only Razorpay refusing THIS payment (HTTP 400 on the payment request: token unknown / not confirmed, amount
        // above the mandate...) is a failed payment. Rejected API keys (401/403), unknown resources (404), conflicts
        // and outages are the platform's problem: they propagate and the engine keeps the attempt pending.
        if (err instanceof ProviderError && !err.retryable && err.code === "failed-precondition" && err.httpStatus === 400) {
          return { status: "failed", paymentId: null, orderId: order.id, failureCode: err.reason || err.providerCode || "payment_failed", failureMessage: err.message };
        }
        throw err;
      }
      const pid = created?.razorpay_payment_id || created?.id || null;
      if (!pid) return { status: "pending", paymentId: null, orderId: order.id, failureCode: null, failureMessage: null };
      // Usually "created" (debited after the pre-debit notice); a few banks answer at once.
      const p = await api.get(`/payments/${encodeURIComponent(pid)}`, { account }).catch(() => null);
      const f = paymentFailure(p);
      return { status: p ? paymentStatus(p) : "pending", paymentId: pid, orderId: order.id, failureCode: f?.code || null, failureMessage: f?.message || null };
    },

    async refund({ paymentId, amountMinor = null, idempotencyKey, notes, account } = {}) {
      if (!paymentId) throw new ProviderError("Nothing to refund: the payment id is missing.", { code: "invalid-argument" });
      const body = { speed: "normal", notes: cleanNotes(notes || {}) };
      if (amountMinor) body.amount = amountMinor;
      const headers = {};
      if (idempotencyKey) {
        let k = String(idempotencyKey).replace(/[^A-Za-z0-9_-]/g, "_").slice(0, 100);
        if (k.length < 10) k = k.padEnd(10, "_");
        headers["X-Refund-Idempotency"] = k;
      }
      const r = await api.post(`/payments/${encodeURIComponent(paymentId)}/refund`, body, { account, headers });
      return { refundId: r.id || null, status: r.status === "processed" ? "succeeded" : r.status === "failed" ? "failed" : "pending", amountMinor: r.amount ?? amountMinor };
    },

    async cancelPaymentMethod({ customerId, tokenId, account } = {}) {
      if (!customerId || !tokenId) return { ok: true };
      try {
        await api.delete(`/customers/${encodeURIComponent(customerId)}/tokens/${encodeURIComponent(tokenId)}`, { account });
      } catch (err) {
        // Already gone: Razorpay answers 404 or 400 "The id provided does not exist".
        if (err.code !== "not-found" && !/does not exist/i.test(err.message || "")) throw err;
      }
      return { ok: true };
    },

    verifyWebhook(rawBody, headers) {
      if (!webhookSecret) throw new ProviderError("Razorpay webhook secret is not configured (RAZORPAY_WEBHOOK_SECRET).", { code: "failed-precondition", providerCode: "provider_unavailable" });
      const raw = Buffer.isBuffer(rawBody) ? rawBody.toString("utf8") : String(rawBody || "");
      const sig = header(headers, "x-razorpay-signature");
      if (!raw || !sig || !safeEqualHex(hmacHex(webhookSecret, raw), sig)) {
        throw new ProviderError("Invalid webhook signature.", { code: "permission-denied", providerCode: "invalid_signature" });
      }
      let event;
      try { event = JSON.parse(raw); } catch { throw new ProviderError("Webhook body is not JSON.", { code: "invalid-argument" }); }
      const eventId = header(headers, "x-razorpay-event-id") || null;
      return { eventId, event };
    },

    normalizeEvent,
  };
}

/** Razorpay webhook body -> normalized events (types.js NormalizedEvent). Pure. */
function normalizeEvent(body, { eventId = null } = {}) {
  if (!body || typeof body !== "object") return [];
  const raw = String(body.event || "");
  const p = body.payload || {};
  const pay = p.payment?.entity || null;
  const order = p.order?.entity || null;
  const refund = p.refund?.entity || null;
  const dispute = p.dispute?.entity || null;
  const token = p.token?.entity || null;
  const base = {
    provider: "razorpay", eventId, accountId: body.account_id || null, rawType: raw, occurredAt: body.created_at ? body.created_at * 1000 : null,
    reference: null, paymentId: null, orderId: null, amountMinor: null, currency: null, failure: null, refundId: null,
    disputeId: null, disputeStatus: null, disputeReason: null, tokenId: null, tokenStatus: null, customerId: null, method: null,
  };
  const fromPayment = (x) => (x ? {
    paymentId: x.id || null, orderId: x.order_id || null, amountMinor: Number.isSafeInteger(x.amount) ? x.amount : null, currency: lower(x.currency),
    reference: x.notes?.reference || null, tokenId: x.token_id || null, customerId: x.customer_id || null, method: x.method || null,
  } : {});

  switch (raw) {
    case "payment.captured":
      return pay ? [{ ...base, ...fromPayment(pay), type: "payment.succeeded" }] : [];
    case "order.paid": {
      if (!pay && !order) return [];
      const fp = fromPayment(pay);
      return [{ ...base, ...fp, orderId: fp.orderId || order?.id || null, reference: fp.reference || order?.notes?.reference || order?.receipt || null, type: "payment.succeeded" }];
    }
    case "payment.failed":
      if (!pay || pay.error_reason === "upi_dummy_payment") return []; // a UPI mandate registration, not a failure
      return [{ ...base, ...fromPayment(pay), type: "payment.failed", failure: paymentFailure(pay) || { code: "payment_failed", message: "The payment failed.", reason: null } }];
    case "refund.processed":
    case "refund.failed":
      if (!refund) return [];
      return [{
        ...base, ...fromPayment(pay), type: raw === "refund.processed" ? "refund.succeeded" : "refund.failed",
        refundId: refund.id || null, paymentId: refund.payment_id || pay?.id || null, amountMinor: refund.amount ?? null,
        currency: lower(refund.currency) || lower(pay?.currency), reference: refund.notes?.reference || pay?.notes?.reference || null,
      }];
    case "payment.dispute.created":
    case "payment.dispute.action_required":
    case "payment.dispute.under_review":
    case "payment.dispute.won":
    case "payment.dispute.lost":
    case "payment.dispute.closed": {
      if (!dispute) return [];
      const closed = /\.(won|lost|closed)$/.test(raw);
      return [{
        ...base, ...fromPayment(pay), type: closed ? "dispute.closed" : "dispute.opened", disputeId: dispute.id || null,
        paymentId: dispute.payment_id || pay?.id || null, amountMinor: dispute.amount ?? null, currency: lower(dispute.currency),
        disputeStatus: dispute.status || null, disputeReason: dispute.reason_code || null,
      }];
    }
    case "token.confirmed":
    case "token.rejected":
    case "token.cancelled":
    case "token.paused": {
      if (!token) return [];
      const st = raw.slice("token.".length);
      return [{
        ...base, type: st === "confirmed" ? "payment_method.active" : "payment_method.revoked", tokenId: token.id || null, tokenStatus: st,
        method: token.method || null, failure: token.recurring_details?.failure_reason ? { code: `token_${st}`, message: str(token.recurring_details.failure_reason, 300), reason: null } : null,
      }];
    }
    default:
      return []; // payment.authorized (capture follows), refund.created, order.notification.*, ...
  }
}

module.exports = { createRazorpayProvider, normalizeEvent, tokenDisplay, paymentStatus };
