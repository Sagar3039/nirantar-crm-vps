/**
 * Billing Cloud Functions (prototype, mock provider).
 *
 *   billing         - agency + sub-account billing (plan, cards, invoices, wallet, usage, rebilling, Stripe connect, sandbox)
 *   saas            - agency reselling ("SaaS mode"): plans, clients, subscribers, stats
 *   payments        - sub-account Payments module (products, invoices, links, transactions, subscriptions)
 *   publicPayments  - unauthenticated hosted checkout for /pay/:type/:token
 *   billingTick     - daily renewals + dunning (scheduled)
 *
 * Every authenticated action resolves the target account through the same
 * guards the rest of the backend uses, so tenant isolation is identical.
 */
const { onCall, onRequest, HttpsError } = require("firebase-functions/v2/https");
const { onSchedule } = require("firebase-functions/v2/scheduler");
const guard = require("../lib/guard");
const { db } = require("../lib/admin");
const { enforceRateLimit } = require("../lib/rateLimit");
const core = require("./core");
const { getProvider } = require("./provider");
const { BillingError } = require("./service");
const { billingService } = require("./hooks");
const { createPaymentsService } = require("./payments");

let _payments = null;
function paymentsService() {
  if (!_payments) _payments = createPaymentsService({ db, provider: getProvider(), billing: billingService() });
  return _payments;
}

const wrap = (fn) => async (request) => {
  try {
    return await fn(request);
  } catch (err) {
    if (err instanceof BillingError) throw new HttpsError(err.code, err.message);
    throw err;
  }
};

// ------------------------------------------------------------ targeting ----
const AGENCY_ONLY = new Set([
  "subscribe", "preview_plan_change", "cancel", "resume", "pause", "admin_cancel", "refund", "chargeback", "set_addon", "set_rebilling", "events", "sandbox", "update_details_agency", "api_keys_list", "api_keys_create", "api_keys_revoke", "card_expiry_alert",
]);

async function resolveTarget(request, data) {
  const scope = data.scope === "subaccount" ? "subaccount" : "agency";
  const caller = await guard.requireActiveUser(request);
  const p = caller.profile;
  if (scope === "agency") {
    const agencyId = guard.isPlatformAdmin(p) ? String(data.agencyId || p.agency_id || "") : p.agency_id;
    if (!agencyId) throw new HttpsError("failed-precondition", "No agency selected.");
    await guard.requireAgencyOwner(request, agencyId);
    return { scope, key: `agency_${agencyId}`, agencyId, accountId: null, caller };
  }
  const accountId = await guard.requireAccountAccess(request, data.accountId);
  const privileged = guard.isPlatformAdmin(p) || guard.isAgencyOwner(p) || guard.isSubAccountAdmin(p);
  if (!privileged) throw new HttpsError("permission-denied", "Only account admins can manage billing.");
  const sub = await guard.loadSubAccount(accountId);
  if (!sub) throw new HttpsError("not-found", "Sub-account not found.");
  return { scope, key: `sub_${accountId}`, agencyId: sub.agency_id, accountId, caller };
}

// -------------------------------------------------------------- billing ----
const billing = onCall(
  wrap(async (request) => {
    const data = request.data || {};
    const action = String(data.action || "");
    const svc = billingService();

    if (action === "catalog") {
      await guard.requireActiveUser(request);
      return { plans: core.PLANS, addons: core.ADDONS, rate_card: core.RATE_CARD, test_cards: core.TEST_CARDS, saas_features: core.SAAS_FEATURES, trial_days: core.TRIAL_DAYS, yearly_discount_months: core.YEARLY_DISCOUNT_MONTHS };
    }

    const t = await resolveTarget(request, data);
    if (t.scope === "subaccount" && AGENCY_ONLY.has(action)) {
      throw new HttpsError("permission-denied", "This action is only available to the agency.");
    }
    await enforceRateLimit(action === "add_card" ? "billing_card" : "billing", t.key, action === "add_card" ? 8 : 60);
    const key = t.key;

    switch (action) {
      case "overview": return svc.getOverview(key);
      case "summary": return { account: svc.summarize(await svc.ensureAccount(key)) };
      case "preview_plan_change": return svc.previewPlanChange(key, { planId: data.planId, interval: data.interval });
      case "subscribe": return svc.subscribe(key, { planId: data.planId, interval: data.interval || "monthly", paymentMethodId: data.paymentMethodId });
      case "cancel": return svc.cancelSubscription(key, { immediately: Boolean(data.immediately), reason: data.reason });
      case "admin_cancel": {
        await guard.requirePlatformAdmin(request);
        return svc.adminCancelSubscription(key, { reason: data.reason, immediately: data.immediately !== false });
      }
      case "pause": return svc.pauseSubscription(key, { reason: data.reason });
      case "resume": return svc.resumeSubscription(key);
      case "refund": {
        await guard.requirePlatformAdmin(request);
        return svc.refundSubscription(String(data.invoiceId || ""), { amountCents: data.amountCents, reason: data.reason });
      }
      case "chargeback": {
        await guard.requirePlatformAdmin(request);
        return svc.recordChargeback(key, { chargeId: data.chargeId, amountCents: data.amountCents, reason: data.reason });
      }
      case "card_expiry_alert": return svc.getCardExpirationAlert(key);
      case "api_keys_list": return { keys: await svc.listApiKeys(t.agencyId) };
      case "api_keys_create": return svc.createApiKey(t.agencyId, { name: data.name, permissions: data.permissions });
      case "api_keys_revoke": return svc.revokeApiKey(t.agencyId, String(data.keyId || ""));
      case "set_addon": return svc.setAddon(key, String(data.addonId || ""), Boolean(data.enabled));
      case "add_card": return svc.addPaymentMethod(key, data.card || {}, { makeDefault: Boolean(data.makeDefault) });
      case "set_default_card": return svc.setDefaultPaymentMethod(key, data.paymentMethodId);
      case "remove_card": return svc.removePaymentMethod(key, data.paymentMethodId);
      case "retry_payment": return svc.retryOpenInvoice(key);
      case "update_details": return svc.updateBillingDetails(key, data.details || {});
      case "invoices": return { invoices: await svc.listInvoices(key) };
      case "top_up": return svc.topUp(key, { amountCents: data.amountCents, paymentMethodId: data.paymentMethodId });
      case "auto_recharge": return svc.setAutoRecharge(key, data.settings || {});
      case "wallet_options": return svc.setWalletOptions(key, data.options || {});
      case "transactions": return { transactions: await svc.listWalletTransactions(key, 300) };
      case "usage": {
        if (!t.agencyId) throw new HttpsError("failed-precondition", "No agency for this account.");
        const periods = await svc.getUsage(t.agencyId, { periods: Math.min(Number(data.periods) || 6, 12), accountId: t.scope === "subaccount" ? t.accountId : null });
        const names = {};
        if (t.scope === "agency") {
          const ids = new Set(periods.flatMap((p) => Object.keys(p.by_account || {})));
          for (const id of ids) {
            const sa = await db.collection("SubAccount").doc(id).get();
            names[id] = sa.exists ? sa.data().name || id : "(deleted)";
          }
        }
        return { periods, names };
      }
      case "set_rebilling": return svc.setRebilling(key, data.settings || {});
      case "events": return { events: await svc.listEvents(t.agencyId) };
      case "stripe_connect": return svc.connectStripe(key, { businessName: data.businessName });
      case "stripe_disconnect": return svc.disconnectStripe(key);
      case "sandbox": return runSandbox(svc, t, data);
      default: throw new HttpsError("invalid-argument", `Unknown billing action "${action}".`);
    }
  })
);

/** Time-travel helpers for the mock environment (what Stripe test clocks / the CLI trigger would do). */
async function runSandbox(svc, t, data) {
  const now = Date.now();
  const acc = await svc.ensureAccount(t.key);
  switch (data.op) {
    case "advance_cycle": {
      if (acc.status === "active") acc.current_period_end = now - 1;
      else if (acc.status === "past_due") acc.next_retry_at = now - 1;
      else if (acc.status === "trialing") acc.trial_end = now - 1;
      else throw new HttpsError("failed-precondition", "Nothing to renew in the current status.");
      await svc._saveAccount(acc);
      return { ok: true, outcome: await svc.renew(t.key, now) };
    }
    case "expire_trial": {
      if (acc.status !== "trialing") throw new HttpsError("failed-precondition", "Account is not trialing.");
      acc.trial_end = now - 1;
      await svc._saveAccount(acc);
      return { ok: true, outcome: await svc.renew(t.key, now) };
    }
    case "simulate_usage": {
      const accountId = String(data.accountId || "");
      const sub = await guard.loadSubAccount(accountId);
      if (!sub || sub.agency_id !== t.agencyId) throw new HttpsError("invalid-argument", "Pick one of your sub-accounts.");
      const units = Math.min(Math.max(Math.round(Number(data.units) || 1), 1), 100000);
      return svc.recordUsage({ accountId, category: String(data.category || ""), units, meta: { simulated: true } });
    }
    case "grant_credit": {
      return svc.adjustWallet(t.key, { amountMicros: core.centsToMicros(Math.min(Math.max(Math.round(Number(data.amountCents) || 0), 100), 100000)), description: "Sandbox credit" });
    }
    default:
      throw new HttpsError("invalid-argument", "Unknown sandbox operation.");
  }
}

// --------------------------------------------------------------- access ----
/**
 * "What may I see/use?" - read by every signed-in user. Drives menus, route
 * guards and upgrade prompts. Platform admins are never restricted.
 * Fails closed on tenancy (you can only ask about your own agency / assigned account).
 */
const access = onCall(
  wrap(async (request) => {
    const data = request.data || {};
    const caller = await guard.requireActiveUser(request);
    const p = caller.profile;
    if (guard.isPlatformAdmin(p) && !data.agencyId && !data.accountId) {
      return { platform_admin: true, state: "ok", features: {}, modules: {}, limits: {}, addons: [] };
    }
    let agencyId = p.agency_id;
    let accountId = null;
    if (data.accountId) {
      accountId = await guard.requireAccountAccess(request, data.accountId);
      const sub = await guard.loadSubAccount(accountId);
      if (!sub) throw new HttpsError("not-found", "Sub-account not found.");
      agencyId = sub.agency_id;
    } else if (guard.isPlatformAdmin(p)) {
      agencyId = String(data.agencyId || "");
    }
    if (!agencyId) return { state: "ok", no_agency: true, features: {}, modules: {}, limits: {}, addons: [] };
    const withUsage = !accountId && (guard.isPlatformAdmin(p) || guard.isAgencyOwner(p));
    const res = await billingService().getAccess({ agencyId, accountId, withUsage });
    return { ...res, platform_admin: guard.isPlatformAdmin(p) };
  })
);

/** Agency owners create sub-accounts here so the plan's sub-account limit cannot be bypassed from the browser. */
const createSubAccount = onCall(
  wrap(async (request) => {
    const data = request.data || {};
    const caller = await guard.requireActiveUser(request);
    const p = caller.profile;
    const agencyId = guard.isPlatformAdmin(p) ? String(data.agencyId || p.agency_id || "") : p.agency_id;
    if (!agencyId) throw new HttpsError("failed-precondition", "No agency is linked to your account.");
    await guard.requireAgencyOwner(request, agencyId);
    await enforceRateLimit("create_subaccount", agencyId, 20);
    return billingService().createSubAccount(agencyId, data.account || {}, { createdBy: caller.uid, skipLimits: guard.isPlatformAdmin(p) });
  })
);

// ----------------------------------------------------------------- SaaS ----
const saas = onCall(
  wrap(async (request) => {
    const data = request.data || {};
    const caller = await guard.requireActiveUser(request);
    const agencyId = guard.isPlatformAdmin(caller.profile) ? String(data.agencyId || caller.profile.agency_id || "") : caller.profile.agency_id;
    if (!agencyId) throw new HttpsError("failed-precondition", "No agency selected.");
    await guard.requireAgencyOwner(request, agencyId);
    await enforceRateLimit("saas", agencyId, 60);
    const svc = billingService();

    switch (data.action) {
      case "overview": {
        const [plans, subscriptions, agency] = await Promise.all([svc.listSaasPlans(agencyId), svc.listSaasSubscriptions(agencyId), svc.ensureAccount(`agency_${agencyId}`)]);
        const stats = await svc.saasStats(agencyId, subscriptions);
        const sums = svc.summarize(agency);
        const subAccounts = [];
        const snap = await db.collection("SubAccount").where("agency_id", "==", agencyId).limit(300).get();
        for (const d of snap.docs) subAccounts.push({ id: d.id, name: d.data().name, email: d.data().email || "" });
        return { plans, subscriptions, stats, stripe_connect: sums.stripe_connect, entitlements: sums.entitlements, rebilling: sums.rebilling, sub_accounts: subAccounts };
      }
      case "save_plan": return svc.saveSaasPlan(agencyId, data.plan || {}, data.planId || null);
      case "delete_plan": return svc.deleteSaasPlan(agencyId, String(data.planId || ""));
      case "create_client": return svc.createSaasClient(agencyId, {
        planId: data.planId, interval: data.interval, client: data.client, card: data.card, subAccountId: data.subAccountId || null,
      });
      case "subscription_action": return svc.saasSubscriptionAction(agencyId, String(data.subscriptionId || ""), String(data.op || ""));
      default: throw new HttpsError("invalid-argument", "Unknown SaaS action.");
    }
  })
);

// ------------------------------------------------------------- payments ----
async function paymentsTarget(request, accountId) {
  const accId = await guard.requireAccountAccess(request, accountId);
  const caller = await guard.requireActiveUser(request);
  const p = caller.profile;
  if (p.role === "viewer") throw new HttpsError("permission-denied", "Viewers cannot use Payments.");
  if (p.role === "staff" && p.permissions?.payments?.enabled === false) throw new HttpsError("permission-denied", "Payments is disabled for your user.");
  return accId;
}

const payments = onCall(
  wrap(async (request) => {
    const data = request.data || {};
    const accountId = await paymentsTarget(request, data.accountId);
    await enforceRateLimit("payments", accountId, 120);
    const svc = paymentsService();
    const b = billingService();
    const key = `sub_${accountId}`;

    switch (data.action) {
      case "status": {
        const acc = await b.ensureAccount(key);
        return { stripe_connect: acc.stripe_connect || { connected: false }, stats: await svc.stats(accountId) };
      }
      case "connect": {
        const caller = await guard.requireActiveUser(request);
        const pr = caller.profile;
        if (!(guard.isPlatformAdmin(pr) || guard.isAgencyOwner(pr) || guard.isSubAccountAdmin(pr))) throw new HttpsError("permission-denied", "Only admins can connect Stripe.");
        return b.connectStripe(key, {});
      }
      case "disconnect": return b.disconnectStripe(key);
      case "list": return { items: await svc.list(String(data.type), accountId) };
      case "save": return svc.save(String(data.type), accountId, data.item || {}, data.id || null);
      case "delete": return svc.remove(String(data.type), accountId, String(data.id || ""));
      case "invoice_action": return svc.invoiceAction(accountId, String(data.id || ""), String(data.op || ""), data.payload || {});
      case "manual_payment": return svc.recordManual(accountId, data.item || {});
      case "refund": return svc.refund(accountId, String(data.id || ""));
      case "cancel_subscription": return svc.cancelSubscription(accountId, String(data.id || ""));
      default: throw new HttpsError("invalid-argument", "Unknown payments action.");
    }
  })
);

/** Public, unauthenticated: the hosted pay page for an invoice / payment link. */
const publicPayments = onCall(
  wrap(async (request) => {
    const data = request.data || {};
    const token = String(data.token || "");
    if (!/^[a-f0-9]{16,64}$/.test(token)) throw new HttpsError("invalid-argument", "Invalid payment link.");
    await enforceRateLimit("publicpay", token.slice(0, 24), data.action === "pay" ? 10 : 60);
    const svc = paymentsService();
    if (data.action === "get") return svc.getPublic(String(data.type), token);
    if (data.action === "pay") return svc.publicPay(String(data.type), token, { card: data.card, payer: data.payer });
    throw new HttpsError("invalid-argument", "Unknown action.");
  })
);

// ------------------------------------------------------------ scheduler ----
const billingTick = onSchedule({ schedule: "every day 02:00", timeZone: "Asia/Kolkata" }, async () => {
  const out = await billingService().tick();
  console.log("[billingTick]", JSON.stringify({ checked: out.checked, changed: out.results.length }));
});

// -------------------------------------------------------------- webhook ----
const stripeWebhook = onRequest(async (req, res) => {
  if (req.method !== "POST") {
    res.status(405).send("Method Not Allowed");
    return;
  }
  try {
    const event = req.body;
    const svc = billingService();
    const result = await svc.processWebhookEvent(event);
    res.status(200).json(result);
  } catch (err) {
    console.error("[stripeWebhook] error:", err.message);
    res.status(400).send(`Webhook Error: ${err.message}`);
  }
});

module.exports = { billing, saas, payments, publicPayments, billingTick, billingService, access, createSubAccount, stripeWebhook };
