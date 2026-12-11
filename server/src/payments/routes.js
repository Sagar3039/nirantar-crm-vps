/**
 * Payments API.
 *   Signed in (inside /v1, src/app.js):
 *     POST /v1/callables/paymentsHub                  the `paymentsHub` callable: { accountId, action, ... } (status, settings_save,
 *                                                     list, get, save, preview, delete, invoice_action, estimate_action, manual_payment, refund,
 *                                                     cancel_subscription, resume_subscription, create_subscription, pdf,
 *                                                     payment_link_for_contact) - same answers as Firebase
 *     POST /v1/callables/createPaymentLinkForContact  text-to-pay contract
 *   Public (no sign-in; paymentsPublicRoutes):
 *     POST /v1/public/payments                        the `paymentsPublic` callable: { action: get | checkout | confirm | accept |
 *                                                     decline | pdf, type, token }  (10 writes / 60 reads a minute per token)
 *     POST /v1/hooks/payments/razorpay                Razorpay webhook (X-Razorpay-Signature on the raw body), 503 until configured
 * Permissions as paymentsCaller + guard.assertPaymentsAction: viewers never; staff by the My Staff Payments boxes
 * (view_payments / record_payments / refund_payments); settings only for sub-account admins. Billing locks apply.
 * "Only assigned data" staff see and change only the payments of contacts assigned to them.
 */
import { createHash } from "node:crypto";
import { isAdminOf, seesOnlyAssigned } from "../auth/permissions.js";
import { STATUS_OF } from "../billing/core.js";
import { hit, clientIp } from "../lib/rateLimit.js";
import { withTx } from "../db/tx.js";

const ACTION_BOX = {
  status: "view_payments", list: "view_payments", get: "view_payments", pdf: "view_payments",
  save: "record_payments", preview: "record_payments", delete: "record_payments", invoice_action: "record_payments", estimate_action: "record_payments",
  manual_payment: "record_payments", payment_link_for_contact: "record_payments", cancel_subscription: "record_payments",
  resume_subscription: "record_payments", create_subscription: "record_payments", refund: "refund_payments",
};
const ADMIN_ONLY = new Set(["settings_save"]);
const LEASE_MS = 60 * 1000;
const MAX_ATTEMPTS = 8;

function mapError(HttpError, err) {
  if (err?.name === "BillingError") return new HttpError(STATUS_OF[err.code] || 400, err.code || "failed-precondition", err.message);
  if (err?.name === "InputError") return err;
  return err;
}

export function paymentsRoutes(api, { pool, guard, HttpError, svc }) {
  async function caller(req, accountId, action) {
    const box = ACTION_BOX[action] || "record_payments";
    const what = box === "view_payments" ? "view payments" : box === "refund_payments" ? "issue refunds" : "create or change invoices and payments";
    const ctx = await guard(req, accountId, { module: "payments", action: "view", boxes: ADMIN_ONLY.has(action) ? [] : [["payments", box, what]] });
    const admin = isAdminOf(ctx.profile, ctx.uid, ctx.accountId, ctx.subAccount);
    if (!admin) {
      const scoped = ctx.profile?.subaccount_access?.[ctx.accountId];
      if ((scoped?.role || ctx.profile?.role) === "viewer") throw new HttpError(403, "permission-denied", "Viewers cannot use Payments.");
      if (ADMIN_ONLY.has(action)) throw new HttpError(403, "permission-denied", "Only account admins can change payment settings.");
    }
    // Live previews while somebody types have their own allowance, per person.
    const used = action === "preview" ? await hit(pool, "payments_preview", `${ctx.accountId}:${ctx.uid}`, 120) : await hit(pool, "payments", ctx.accountId, 150);
    if (!used.ok) throw new HttpError(429, "resource-exhausted", "Too many requests. Try again in a minute.");
    return { ...ctx, admin, s: svc.withActor(ctx.actor, { onlyUid: seesOnlyAssigned(ctx) ? ctx.uid : null }) };
  }

  api.post("/callables/paymentsHub", async (req) => {
    const data = req.body || {};
    const action = String(data.action || "");
    const t = await caller(req, String(data.accountId || ""), action);
    const { s, accountId } = t;
    try {
      switch (action) {
        case "status": {
          const [connection, stats, settings, business] = await Promise.all([s.connection(accountId), s.stats(accountId), s.getSettings(accountId), s.businessFor(accountId)]);
          return { connection, stats, business, gst_available: await s.gstAvailable(accountId, settings), settings: s.settingsView(settings), stripe: { configured: false, connect_ready: false, webhook_ready: false, livemode: false }, provider: connection, is_admin: t.admin };
        }
        case "settings_save": return await s.saveSettings(accountId, data.settings || {});
        case "list": return { items: await s.list(String(data.type), accountId) };
        case "get":
          if (!["invoice", "estimate"].includes(data.type)) throw new HttpError(400, "invalid-argument", "Unknown resource.");
          return { item: await s.getOwned(data.type, accountId, String(data.id || "")) };
        case "preview": return await s.preview(String(data.type), accountId, { input: data.item || null, id: data.id || null, pdf: Boolean(data.pdf) });
        case "save":
          if (data.type === "coupon" && !t.admin) throw new HttpError(403, "permission-denied", "Only account admins can change coupons.");
          return await s.save(String(data.type), accountId, data.item || {}, data.id || null);
        case "delete":
          if (data.type === "coupon" && !t.admin) throw new HttpError(403, "permission-denied", "Only account admins can change coupons.");
          return await s.remove(String(data.type), accountId, String(data.id || ""));
        case "invoice_action":
          if (String(data.op || "") === "credit_note") await guard(req, accountId, { module: "payments", action: "view", boxes: [["payments", "refund_payments", "issue refunds"]] });
          return await s.invoiceAction(accountId, String(data.id || ""), String(data.op || ""), data.payload || {});
        case "estimate_action": return await s.estimateAction(accountId, String(data.id || ""), String(data.op || ""), data.payload || {});
        case "manual_payment": return await s.recordManual(accountId, data.item || {});
        case "refund": return await s.refund(accountId, String(data.id || ""), { amountCents: data.amountCents ?? null, reason: data.reason || "" });
        case "cancel_subscription": return await s.cancelSubscription(accountId, String(data.id || ""), { atPeriodEnd: Boolean(data.atPeriodEnd) });
        case "resume_subscription": return await s.resumeSubscription(accountId, String(data.id || ""));
        case "create_subscription": return await s.createSubscription(accountId, data.item || {});
        case "pdf": return await s.pdfOwned(accountId, String(data.type || "invoice"), String(data.id || ""));
        case "payment_link_for_contact": return await s.createPaymentLinkForContact(accountId, data);
        case "stripe_connect_url": case "connect_test": case "disconnect":
          throw new HttpError(400, "failed-precondition", "Online card payments aren't available yet. You can send invoices and record payments yourself.");
        case "gstr1": throw new HttpError(400, "unimplemented", "The GSTR-1 download isn't available yet.");
        default: throw new HttpError(400, "invalid-argument", "Unknown payments action.");
      }
    } catch (err) {
      throw mapError(HttpError, err);
    }
  });

  api.post("/callables/createPaymentLinkForContact", async (req) => {
    const data = req.body || {};
    const t = await caller(req, String(data.accountId || ""), "payment_link_for_contact");
    try {
      return await t.s.createPaymentLinkForContact(t.accountId, { contactId: data.contactId, amountCents: data.amountCents ?? null, productId: data.productId || null, description: data.description || "", send: data.send || null });
    } catch (err) { throw mapError(HttpError, err); }
  });
}

/** Public payment page + provider webhook (outside the authenticated scope). */
export function paymentsPublicRoutes(app, { pool, HttpError, svc, providers, log = () => {} }) {
  app.post("/v1/public/payments", async (req) => {
    const data = req.body || {};
    const tok = String(data.token || "");
    const type = String(data.type || "");
    if (!/^[a-f0-9]{16,64}$/.test(tok)) throw new HttpError(400, "invalid-argument", "Invalid payment link.");
    if (!["invoice", "link", "estimate"].includes(type)) throw new HttpError(400, "invalid-argument", "Unknown payment page.");
    const writes = ["pay", "checkout", "confirm", "accept", "decline"].includes(data.action);
    const rl = await hit(pool, writes ? "publicpay_w" : "publicpay", tok.slice(0, 24), writes ? 10 : 60);
    const ip = await hit(pool, "publicpay_ip", createHash("sha256").update(clientIp(req)).digest("hex").slice(0, 32), 120);
    if (!rl.ok || !ip.ok) throw new HttpError(429, "resource-exhausted", "Too many requests. Try again in a minute.");
    try {
      switch (data.action) {
        case "get": return await svc.getPublic(type, tok, { couponCode: data.coupon_code || null });
        case "checkout": return await svc.createCheckout(type, tok, { payer: data.payer || {} });
        case "confirm": return await svc.confirmCheckout(type, tok, data);
        case "accept": return await svc.estimateRespond(tok, { accept: true, name: data.name });
        case "decline": return await svc.estimateRespond(tok, { accept: false, reason: data.reason });
        case "pdf": return await svc.pdfPublic(type, tok);
        case "pay": throw new HttpError(400, "failed-precondition", "Card payments on this page are not available. Pay the business directly.");
        default: throw new HttpError(400, "invalid-argument", "Unknown action.");
      }
    } catch (err) { throw mapError(HttpError, err); }
  });

  app.register(async (hooks) => {
    hooks.addContentTypeParser("application/json", { parseAs: "buffer", bodyLimit: 1024 * 1024 }, (req, body, done) => done(null, body));
    hooks.post("/v1/hooks/payments/razorpay", async (req, reply) => {
      const out = await handleRazorpayWebhook({ pool, rawBody: req.body, headers: req.headers, provider: providers.razorpay, svc, log });
      return reply.code(out.status).send(out.body);
    });
  });
}

/**
 * Port of billing/razorpayWebhook.handleRazorpayWebhook on payment_webhook_events: signature first (400 bad, 503 not
 * configured), stored once per x-razorpay-event-id, a processed event answers 200 at once, 409 while another delivery
 * holds the lease, 500 on a transient failure (Razorpay retries), 200 + poison after MAX_ATTEMPTS.
 */
export async function handleRazorpayWebhook({ pool, rawBody, headers, provider, svc, now = () => Date.now(), log = () => {} }) {
  if (!provider || provider.name !== "razorpay") return { status: 503, body: { error: "Razorpay is not set up here." } };
  let verified;
  try {
    verified = provider.verifyWebhook(rawBody, headers);
  } catch (err) {
    if (err.providerCode === "provider_unavailable") return { status: 503, body: { error: "Webhook not configured" } };
    return { status: 400, body: { error: "Invalid signature" } };
  }
  const raw = Buffer.isBuffer(rawBody) ? rawBody : Buffer.from(String(rawBody || ""), "utf8");
  const eventId = verified.eventId || `body_${createHash("sha256").update(raw).digest("hex").slice(0, 40)}`;
  const event = verified.event || {};
  const normalized = provider.normalizeEvent(event, { eventId });
  const id = `razorpay_${String(eventId).replace(/[^A-Za-z0-9_-]/g, "_").slice(0, 120)}`;
  const t = now();
  const claim = await withTx(pool, { type: "system", id: "razorpay_webhook" }, async (tx) => {
    const { rows } = await tx.query("SELECT status, attempts, lease_until FROM payment_webhook_events WHERE id = $1 FOR UPDATE", [id]);
    const cur = rows[0];
    if (cur?.status === "processed") return "duplicate";
    if (cur?.status === "processing" && cur.lease_until && cur.lease_until.getTime() > t) return "in_progress";
    await tx.query(
      `INSERT INTO payment_webhook_events (id, provider, scope, raw_type, status, attempts, lease_until, doc)
       VALUES ($1, 'razorpay', 'payments', $2, 'processing', 1, to_timestamp($3 / 1000.0), $4)
       ON CONFLICT (id) DO UPDATE SET status = 'processing', attempts = payment_webhook_events.attempts + 1, lease_until = EXCLUDED.lease_until, doc = EXCLUDED.doc`,
      [id, String(event.event || ""), t + LEASE_MS, { events: normalized.map((e) => ({ type: e.type, payment_id: e.paymentId, order_id: e.orderId, refund_id: e.refundId })) }],
    );
    return "claimed";
  });
  if (claim === "duplicate") return { status: 200, body: { ok: true, duplicate: true } };
  if (claim === "in_progress") return { status: 409, body: { error: "This event is being processed; retry later.", in_progress: true } };
  try {
    const results = [];
    for (const e of normalized) results.push({ type: e.type, ...(await svc.processProviderEvent(e)) });
    await pool.query("UPDATE payment_webhook_events SET status = 'processed', processed_at = now(), lease_until = NULL, last_error = NULL, doc = doc || $2 WHERE id = $1", [id, { results }]);
    return { status: 200, body: { ok: true, results } };
  } catch (err) {
    const { rows } = await pool.query("SELECT attempts FROM payment_webhook_events WHERE id = $1", [id]);
    const poison = (err?.name === "BillingError" && ["invalid-argument", "failed-precondition", "not-found"].includes(err.code)) || (rows[0]?.attempts || 0) >= MAX_ATTEMPTS;
    log(`[razorpay webhook] ${eventId} failed${poison ? " (poison)" : ""}: ${err.message}`);
    await pool.query("UPDATE payment_webhook_events SET status = $2, lease_until = NULL, last_error = $3 WHERE id = $1", [id, poison ? "poison" : "failed", String(err.message || err).slice(0, 500)]);
    return poison ? { status: 200, body: { ok: false, poison: true } } : { status: 500, body: { error: "Processing failed; Razorpay will retry." } };
  }
}
