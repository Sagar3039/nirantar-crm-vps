/**
 * Wave module "payments": Cloud Functions added by the payments build agent. Every export here is
 * re-exported from functions/index.js automatically (see the wave block at the bottom of index.js).
 *
 *   paymentsHub                  signed-in: everything on the sub-account Payments page (superset of `payments`)
 *   paymentsPublic               public: hosted /pay/:type/:token page (invoice, link, estimate) - Stripe Checkout
 *                                or test-mode cards, coupons, estimate accept/decline, PDF download
 *   createPaymentLinkForContact  signed-in: text-to-pay contract for the conversations module
 *   paymentsStripeOAuthCallback  HTTP: Stripe Connect (Standard) OAuth redirect target
 *   paymentsStripeWebhook        HTTP: Stripe Connect webhook (signature-verified, idempotent)
 *   paymentsDailyTick            scheduled: recurring invoices, reminders, test-mode renewals/dunning, estimate expiry
 *
 * Secrets are read from process.env (STRIPE_SECRET_KEY, STRIPE_WEBHOOK_SECRET, STRIPE_CONNECT_CLIENT_ID) so a
 * missing secret never breaks deploys: the module then runs in "Test mode" with the mock provider.
 */
const { onCall, onRequest, HttpsError } = require("firebase-functions/v2/https");
const { onSchedule } = require("firebase-functions/v2/scheduler");
const guard = require("../lib/guard");
const { db } = require("../lib/admin");
const { enforceRateLimit } = require("../lib/rateLimit");
const { getProvider } = require("../billing/provider");
const { billingService } = require("../billing/hooks");
const { createPaymentsService } = require("../billing/payments");
const { getStripeGateway, stripeStatus } = require("../billing/stripe");
const { buildDocumentPdf } = require("./payments/pdf");
const { zipEntry, zipDirectory } = require("../dataRights/zip");

/** "INV/26-27/0001" -> "INV-26-27-0001.pdf" (a GST number has slashes; a file name cannot). */
const pdfName = (d) => `${String(d.doc.number || (d.type === "invoice" ? "draft-invoice" : d.type)).replace(/[^A-Za-z0-9._-]+/g, "-")}.pdf`;
/** { "b2b.csv": text, ... } -> one zip file (Buffer). */
function zipFiles(files) {
  const entries = Object.entries(files).map(([name, text]) => zipEntry(name, Buffer.from(String(text), "utf8")));
  return Buffer.concat([...entries.map((e) => e.bytes), zipDirectory(entries.map((e) => e.meta))]);
}
const { appOrigin, ownWebOrigins } = require("../lib/appUrls");
const { oauthRedirectUri: redirectUriFor } = require("../lib/functionUrl");

// ------------------------------------------------------------------ wiring ----
const LOCAL_DEV_ORIGINS = ["http://localhost:5173", "http://127.0.0.1:5173", "http://localhost:5000"];
/** Our own web origins (APP_ORIGIN / APP_BASE_URL and the hosting domains, see lib/appUrls.js), local dev, PAYMENTS_ALLOWED_ORIGINS. */
function allowedOrigins() {
  const list = new Set([...ownWebOrigins(), ...LOCAL_DEV_ORIGINS]);
  for (const o of String(process.env.PAYMENTS_ALLOWED_ORIGINS || "").split(",")) if (o.trim()) list.add(o.trim().replace(/\/+$/, ""));
  return list;
}
const appBaseUrl = () => appOrigin();
/** The caller's own web origin when it is one of ours (so links work on custom domains / localhost), else null. */
function callerOrigin(request) {
  const o = String(request?.rawRequest?.headers?.origin || "").replace(/\/+$/, "");
  return o && allowedOrigins().has(o) ? o : null;
}
/** Registered in Stripe Connect settings: STRIPE_CONNECT_REDIRECT_URI, else the paymentsStripeOAuthCallback URL. */
const oauthRedirectUri = () => redirectUriFor("stripeConnect");

const notify = {
  // A pay link is a key to the invoice, so it is sent exactly as given (no click tracking).
  async email({ accountId, to, subject, html, text, replyTo, senderName, category }) {
    const { sendEmailInternal } = require("../email");
    return sendEmailInternal({ to, subject, html, text, subAccountId: accountId, replyTo, senderName, category, disableTracking: true });
  },
  async sms({ accountId, to, message, contactId }) {
    const { deliverSms } = require("../twilioMessaging");
    const res = await deliverSms(accountId, { to, message, contactId: contactId || null });
    // Show the message in the contact's conversation like any other outbound SMS.
    try {
      await db.collection("Activity").add({
        type: "sms", title: `SMS Sent to ${res.formattedTo || to}`, description: message, contact_id: contactId || null, sub_account_id: accountId,
        sender_name: "Payments", owner_name: "Payments", status: "sent", provider_sid: res.sid || null, direction: "outbound",
        to_number: res.formattedTo || to, ...(res.formattedFrom ? { from_number: res.formattedFrom } : {}), source: "payments", created_date: new Date().toISOString(),
      });
    } catch (err) { console.warn("[payments] could not log SMS activity:", err.message); }
    return res;
  },
};

let _svc = null;
function svc() {
  if (!_svc) _svc = createPaymentsService({ db, provider: getProvider(), billing: billingService(), stripe: getStripeGateway(), notify, appUrl: appBaseUrl, estimateAnswered: (...a) => require("../lib/notifyEvents").estimateAnswered(...a) });
  return _svc;
}

const wrap = (fn) => async (request) => {
  try {
    return await fn(request);
  } catch (err) {
    if (err instanceof HttpsError) throw err;
    if (err?.name === "BillingError" && err.code) throw new HttpsError(err.code, err.message);
    if (String(err?.type || "").startsWith("Stripe")) throw new HttpsError("failed-precondition", `Stripe: ${err.message}`);
    console.error("[payments]", err);
    throw new HttpsError("internal", "Something went wrong with Payments. Please try again.");
  }
};

async function paymentsCaller(request, accountId) {
  const accId = await guard.requireAccountAccess(request, accountId);
  const caller = await guard.requireActiveUser(request);
  const p = caller.profile;
  const sub = await guard.loadSubAccount(accId);
  if (!sub) throw new HttpsError("not-found", "Sub-account not found.");
  const admin = guard.isPlatformAdmin(p) || (guard.isAgencyOwner(p) && p.agency_id === sub.agency_id) || guard.isSubAccountAdmin(p, accId) || guard.isSubAccountOwnerOf(sub, caller.uid);
  // Admins always have Payments, even when an old staff entry for this sub-account is still on their profile (someone
  // promoted to platform admin or agency owner), as in guard.staffCan. For everyone else the role and permissions for
  // THIS sub-account (subaccount_access[acc]) win over the account-wide ones.
  if (!admin) {
    const scoped = p.subaccount_access?.[accId];
    const roleHere = scoped?.role || p.role;
    const payPerm = ((scoped && scoped.permissions) || p.permissions || {}).payments;
    if (roleHere === "viewer") throw new HttpsError("permission-denied", "Viewers cannot use Payments.");
    if (roleHere === "staff" && (payPerm === false || payPerm?.enabled === false)) throw new HttpsError("permission-denied", "Payments is disabled for your user.");
  }
  return { accountId: accId, caller, admin, sub };
}
const requireAdmin = (t) => { if (!t.admin) throw new HttpsError("permission-denied", "Only account admins can change payment settings."); };

// --------------------------------------------------------------- paymentsHub ----
const paymentsHub = onCall(
  wrap(async (request) => {
    const data = request.data || {};
    const t = await paymentsCaller(request, data.accountId);
    const { accountId } = t;
    await enforceRateLimit("payments", accountId, 150);
    // My Staff > Payments checkboxes: view / record payments / issue refunds (admins always pass).
    if (!["settings_save", "stripe_connect_url", "connect_test", "disconnect"].includes(data.action)) {
      guard.assertPaymentsAction({ ...t.caller.profile, uid: t.caller.uid }, accountId, data.action, t.sub);
    }
    const s = svc();

    switch (data.action) {
      case "status": {
        const [connection, stats, settings] = await Promise.all([s.connection(accountId), s.stats(accountId), s.getSettings(accountId)]);
        const st = stripeStatus();
        return { connection, stats, settings: s.settingsView(settings), stripe: { configured: st.configured, connect_ready: st.connect_ready, webhook_ready: st.webhook_ready, livemode: st.livemode }, is_admin: t.admin };
      }
      case "settings_save": requireAdmin(t); return s.saveSettings(accountId, data.settings || {});
      case "stripe_connect_url": {
        requireAdmin(t);
        await enforceRateLimit("payments_connect", accountId, 10);
        return s.stripeConnectUrl(accountId, { uid: t.caller.uid, redirectUri: oauthRedirectUri(), returnTo: callerOrigin(request) });
      }
      case "connect_test": requireAdmin(t); return s.mockConnect(accountId);
      case "disconnect": requireAdmin(t); return s.stripeDisconnect(accountId);
      case "list": return { items: await s.list(String(data.type), accountId) };
      case "save":
        if (data.type === "coupon") requireAdmin(t);
        return s.save(String(data.type), accountId, data.item || {}, data.id || null);
      case "delete":
        if (data.type === "coupon") requireAdmin(t);
        return s.remove(String(data.type), accountId, String(data.id || ""));
      case "invoice_action":
        // A credit note gives value back like a refund: the same "issue refunds" permission.
        if (String(data.op || "") === "credit_note") guard.assertPaymentsAction({ ...t.caller.profile, uid: t.caller.uid }, accountId, "refund", t.sub);
        return s.invoiceAction(accountId, String(data.id || ""), String(data.op || ""), data.payload || {});
      case "gstr1": {
        // GSTR-1 CSVs (one zip) for the account's GST invoices and credit notes in a date range. Admins only.
        requireAdmin(t);
        await enforceRateLimit("payments_gstr1", accountId, 10);
        const out = await s.gstr1Export(accountId, { from: String(data.from || ""), to: String(data.to || "") });
        return { filename: out.filename, base64: zipFiles(out.files).toString("base64"), summary: out.summary, warnings: out.warnings };
      }
      case "estimate_action": return s.estimateAction(accountId, String(data.id || ""), String(data.op || ""), data.payload || {});
      case "manual_payment": return s.recordManual(accountId, data.item || {});
      case "refund": return s.refund(accountId, String(data.id || ""), { amountCents: data.amountCents ?? null, reason: data.reason || "" });
      case "cancel_subscription": return s.cancelSubscription(accountId, String(data.id || ""), { atPeriodEnd: Boolean(data.atPeriodEnd) });
      case "resume_subscription": return s.resumeSubscription(accountId, String(data.id || ""));
      case "pdf": {
        const d = await s.pdfDataOwned(accountId, String(data.type || "invoice"), String(data.id || ""));
        return { filename: pdfName(d), base64: buildDocumentPdf(d).toString("base64") };
      }
      case "payment_link_for_contact":
        return s.createPaymentLinkForContact(accountId, data);
      default: throw new HttpsError("invalid-argument", "Unknown payments action.");
    }
  })
);

// ------------------------------------------------------------ paymentsPublic ----
const paymentsPublic = onCall(
  wrap(async (request) => {
    const data = request.data || {};
    const token = String(data.token || "");
    const type = String(data.type || "");
    if (!/^[a-f0-9]{16,64}$/.test(token)) throw new HttpsError("invalid-argument", "Invalid payment link.");
    if (!["invoice", "link", "estimate"].includes(type)) throw new HttpsError("invalid-argument", "Unknown payment page.");
    const writes = ["pay", "checkout", "accept", "decline"].includes(data.action);
    await enforceRateLimit(writes ? "publicpay_w" : "publicpay", token.slice(0, 24), writes ? 10 : 60);
    const s = svc();
    switch (data.action) {
      case "get": return s.getPublic(type, token, { couponCode: data.coupon_code || null });
      case "pay": return s.publicPay(type, token, { card: data.card, payer: data.payer || {} }); // Test mode only
      case "checkout": return s.createCheckout(type, token, { payer: data.payer || {}, origin: callerOrigin(request) });
      case "confirm": return s.confirmCheckout(type, token, String(data.session_id || ""));
      case "accept": return s.estimateRespond(token, { accept: true, name: data.name });
      case "decline": return s.estimateRespond(token, { accept: false, reason: data.reason });
      case "pdf": {
        const d = await s.pdfDataPublic(type, token);
        return { filename: pdfName(d), base64: buildDocumentPdf(d).toString("base64") };
      }
      default: throw new HttpsError("invalid-argument", "Unknown action.");
    }
  })
);

// ------------------------------------------------- text-to-pay (contract) ----
/**
 * createPaymentLinkForContact({ accountId, contactId, amountCents?, productId?, description?, send? })
 *   -> { ok, type: "invoice"|"link", id, url, amount_cents, token, number?, delivery? }
 * One of amountCents (>= 50) or productId is required. Recurring products return a payment link (so the purchase
 * starts a subscription); everything else returns a sent invoice. `send` ({ email?, sms? }) optionally delivers it.
 */
const createPaymentLinkForContact = onCall(
  wrap(async (request) => {
    const data = request.data || {};
    const t = await paymentsCaller(request, data.accountId);
    await enforceRateLimit("payments_ttp", t.accountId, 30);
    return svc().createPaymentLinkForContact(t.accountId, {
      contactId: data.contactId, amountCents: data.amountCents ?? null, productId: data.productId || null, description: data.description || "", send: data.send || null,
    });
  })
);

// --------------------------------------------------- Stripe OAuth callback ----
const paymentsStripeOAuthCallback = onRequest(async (req, res) => {
  const q = req.query || {};
  let out;
  try {
    out = await svc().stripeConnectCallback({ code: q.code, state: q.state, error: q.error || null });
  } catch (err) {
    console.error("[paymentsStripeOAuthCallback]", err.message);
    out = { ok: false, error: "exchange_failed" };
  }
  const origin = out.returnTo && allowedOrigins().has(out.returnTo) ? out.returnTo : appBaseUrl();
  if (out.billingKey) {
    // Agency SaaS connection -> back to Settings > Stripe.
    res.redirect(302, `${origin}/settings?tab=stripe&stripe=${out.ok ? "connected" : `error&reason=${encodeURIComponent(out.error || "failed")}`}`);
    return;
  }
  const dest = out.accountId
    ? `${origin}/account/${encodeURIComponent(out.accountId)}/payments?tab=settings&stripe=${out.ok ? "connected" : `error&reason=${encodeURIComponent(out.error || "failed")}`}`
    : `${origin}/?stripe=error`;
  res.redirect(302, dest);
});

// ----------------------------------------------------------- Stripe webhook ----
const paymentsStripeWebhook = onRequest(async (req, res) => {
  if (req.method !== "POST") { res.status(405).send("Method Not Allowed"); return; }
  const gw = getStripeGateway();
  if (!gw.configured || !process.env.STRIPE_WEBHOOK_SECRET) {
    console.error("[paymentsStripeWebhook] Stripe or STRIPE_WEBHOOK_SECRET is not configured - refusing.");
    res.status(503).send("Webhook not configured");
    return;
  }
  let event;
  try {
    event = gw.constructEvent(req.rawBody, req.get ? req.get("stripe-signature") : req.headers?.["stripe-signature"]);
  } catch (err) {
    res.status(400).send(`Invalid signature: ${err.message}`);
    return;
  }
  try {
    const result = await svc().handleStripeEvent(event);
    res.status(200).json({ received: true, result });
  } catch (err) {
    console.error("[paymentsStripeWebhook]", event?.type, err.message);
    res.status(500).send("Webhook handler failed"); // Stripe retries
  }
});

// -------------------------------------------------------------- daily tick ----
/**
 * B7: pages through every recurring template, sent invoice, test-mode subscription, sent estimate and parked Stripe
 * event (no 2000 / 3000 cap), stops at ~8 minutes of the 9-minute timeout and stores where each step stopped in
 * BillingConfig/payments_tick_state; the next run resumes from there.
 */
const PAYMENTS_TICK_BUDGET_MS = 8 * 60 * 1000;
const paymentsDailyTick = onSchedule({ schedule: "every day 08:00", timeZone: "Asia/Kolkata", maxInstances: 1, timeoutSeconds: 540 }, async () => {
  const out = await svc().scheduledTick({ budgetMs: PAYMENTS_TICK_BUDGET_MS });
  console.log("[paymentsDailyTick]", JSON.stringify({
    recurring: out.recurring.length, reminders: out.reminders.length, renewals: out.renewals.length, expired_estimates: out.expired_estimates,
    parked_webhooks: out.parked_webhooks, complete: out.complete, errors: out.errors.slice(0, 20),
  }));
});

/** Agency SaaS mode: the live Stripe Connect OAuth URL (billing api "stripe_connect" in Stripe mode). */
async function agencyStripeConnectUrl(request, billingKey, { email = "", businessName = "" } = {}) {
  return svc().agencyConnectUrl(billingKey, { uid: request.auth?.uid || null, redirectUri: oauthRedirectUri(), returnTo: callerOrigin(request), email, businessName });
}

module.exports = { paymentsHub, paymentsPublic, createPaymentLinkForContact, paymentsStripeOAuthCallback, paymentsStripeWebhook, paymentsDailyTick, agencyStripeConnectUrl, _paymentsCaller: paymentsCaller };
