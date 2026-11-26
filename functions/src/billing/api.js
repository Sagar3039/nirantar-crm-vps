/**
 * Billing Cloud Functions.
 *
 *   billing         - agency + sub-account billing (plan, payment methods, invoices, wallet, usage, rebilling, connect, sandbox)
 *   saas            - agency reselling ("SaaS mode"): plans, clients, subscribers, stats
 *   payments        - sub-account Payments module (products, invoices, links, transactions, subscriptions)
 *   publicPayments  - unauthenticated hosted checkout for /pay/:type/:token
 *   billingTick     - daily renewals + dunning (scheduled, paginated, resumable)
 *   razorpayWebhook - Razorpay payment / refund / dispute / token events (razorpayWebhook.js)
 *
 * Platform billing runs on the provider chosen by providers/registry.js (BILLING_PROVIDER: razorpay | stripe | mock,
 * fail closed). The Razorpay secrets are bound only to billing, billingTick, billingLockMirror and razorpayWebhook,
 * and only when BILLING_PROVIDER=razorpay is in the deploy-time env (see registry.billingSecretOptions).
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
const { getPaymentProvider, providerInfo, billingSecretOptions } = require("./providers/registry");
const { BillingError, fmtMoney } = require("./service");
const { billingService } = require("./hooks");
const { writeAudit } = require("../lib/audit");
const auditContext = require("../audit/context");
const { createPaymentsService } = require("./payments");
const { describePolicy } = require("./whoPays");
const { billingDocumentPdf } = require("./taxPdf");
const { zipEntry, zipDirectory } = require("../dataRights/zip");

/** { "b2b.csv": text, ... } -> one zip (base64) for the GSTR-1 download. */
function zipBase64(files) {
  const entries = Object.entries(files).map(([name, text]) => zipEntry(name, Buffer.from(String(text), "utf8")));
  return Buffer.concat([...entries.map((e) => e.bytes), zipDirectory(entries.map((e) => e.meta))]).toString("base64");
}
/** "INV/26-27/0001" -> "INV-26-27-0001.pdf". */
const pdfFile = (name) => `${String(name || "document").replace(/[^A-Za-z0-9._-]+/g, "-")}.pdf`;

/** The three fields Razorpay Checkout hands the browser after a payment; nothing else from the client is used. */
const checkoutPayload = (data) => ({
  razorpay_payment_id: String(data.razorpay_payment_id || "").slice(0, 100),
  razorpay_order_id: String(data.razorpay_order_id || "").slice(0, 100),
  razorpay_signature: String(data.razorpay_signature || "").slice(0, 200),
});

let _payments = null;
function paymentsService() {
  // With the Stripe gateway, like paymentsHub: the legacy callables must see a live connection and the server's Stripe
  // Connect setup, or test mode (and its 4242 card) stays reachable through them (B14).
  if (!_payments) _payments = createPaymentsService({ db, provider: getProvider(), billing: billingService(), stripe: require("./stripe").getStripeGateway() });
  return _payments;
}

const wrap = (fn) => async (request) => {
  try {
    return await fn(request);
  } catch (err) {
    // LifecycleError (lifecycle.js) and DeletionError (dataRights) are separate classes that carry the same kind of code.
    if (err instanceof BillingError || err?.name === "BillingError" || err?.name === "DeletionError") throw new HttpsError(err.code, err.message);
    throw err;
  }
};

// ------------------------------------------------------------ targeting ----
const AGENCY_ONLY = new Set([
  "start_trial", "subscribe", "preview_plan_change", "cancel", "resume", "pause", "admin_cancel", "refund", "chargeback", "set_addon", "set_rebilling", "events", "sandbox", "update_details_agency", "api_keys_list", "api_keys_create", "api_keys_revoke", "card_expiry_alert",
  "gstr1_export",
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
  const sub = await guard.loadSubAccount(accountId);
  if (!sub) throw new HttpsError("not-found", "Sub-account not found.");
  const privileged = guard.isPlatformAdmin(p) || (guard.isAgencyOwner(p) && p.agency_id === sub.agency_id)
    || guard.isSubAccountAdmin(p, accountId) || guard.isSubAccountOwnerOf(sub, caller.uid);
  if (!privileged) throw new HttpsError("permission-denied", "Only account admins can manage billing.");
  return { scope, key: `sub_${accountId}`, agencyId: sub.agency_id, accountId, caller };
}

/** Is the caller a billing admin of anything (same people resolveTarget admits, without a named target)? */
async function mayManageSomeBilling(caller) {
  const p = caller.profile || {};
  if (guard.isPlatformAdmin(p) || (guard.isAgencyOwner(p) && p.agency_id)) return true;
  if (guard.isSubAccountAdmin(p)) return true;
  const scopedAdmin = Object.entries(p.subaccount_access || {})
    .some(([id, a]) => a && a.status !== "suspended" && guard.isSubAccountAdmin(p, id));
  if (scopedAdmin) return true;
  const owned = await db.collection("SubAccount").where("owner_uid", "==", caller.uid).limit(1).get();
  return !owned.empty;
}

// -------------------------------------------------------------- billing ----
/** Plan / add-on / pause prices in a non-USD currency for the catalog (null where the owner has not set them yet). */
async function catalogPrices(svc, currency) {
  const book = await svc.priceBook(currency);
  const tryAmt = (fn) => { try { return fn(); } catch { return null; } };
  const plans = {};
  for (const p of core.PLANS) plans[p.id] = { monthly: tryAmt(() => book.plan(p.id, "monthly")), yearly: tryAmt(() => book.plan(p.id, "yearly")) };
  const addons = {};
  for (const a of core.ADDONS) addons[a.id] = { monthly: tryAmt(() => book.addon(a.id)) };
  const wallet = tryAmt(() => book.wallet());
  return {
    currency: currency.toUpperCase(), plans, addons, pause: tryAmt(() => book.pause()),
    wallet: wallet ? { topup_min: wallet.topupMin, topup_max: wallet.topupMax } : null,
    complete: Object.values(plans).every((p) => p.monthly !== null && p.yearly !== null),
  };
}

const billing = onCall(
  { ...billingSecretOptions() },
  wrap(async (request) => {
    const data = request.data || {};
    const action = String(data.action || "");
    const svc = billingService();
    const provider = getPaymentProvider();

    if (action === "catalog") {
      await guard.requireActiveUser(request);
      // payment_mode "razorpay": Razorpay Checkout (payment_method_setup_*, top_up_*, invoice_pay_*);
      // "stripe" (legacy): cards are added with Stripe Elements; "test": the mock provider (Stripe test cards only).
      const mode = provider.name === "razorpay" ? "razorpay" : provider.name === "stripe" ? "stripe" : "test";
      const currency = provider.capabilities?.defaultCurrency || "usd";
      // Plan / add-on / usage prices are in `currency` (minor units; usage in micros). For INR they come from
      // BillingConfig/prices; a price the owner has not set yet is null (the app shows it as unavailable).
      let plans = core.PLANS;
      let addons = core.ADDONS;
      let rateCard = core.RATE_CARD;
      let prices = null;
      if (currency !== "usd") {
        prices = await catalogPrices(svc, currency);
        const book = await svc.priceBook(currency);
        plans = core.PLANS.map((p) => ({ ...p, price_monthly: prices.plans[p.id].monthly, price_yearly: prices.plans[p.id].yearly }));
        addons = core.ADDONS.map((a) => ({ ...a, price_monthly: prices.addons[a.id].monthly }));
        rateCard = Object.fromEntries(Object.entries(core.RATE_CARD).map(([k, r]) => [k, { ...r, micros: book.usage(k) }]));
      }
      return {
        currency: currency.toUpperCase(),
        // Who pays the provider per usage type (whoPays.js, decision D3): "wallet", "wallet_when_platform_email",
        // "wallet_when_platform_numbers" or "own_provider" (billed by the customer's own Twilio / SendGrid, not the wallet).
        usage_billing: describePolicy(Object.keys(core.RATE_CARD), await svc.usagePolicy()),
        plans, addons, rate_card: rateCard, test_cards: mode === "test" ? core.TEST_CARDS : [],
        saas_features: core.SAAS_FEATURES, trial_days: (await svc.trialPolicy()).trial_days, yearly_discount_months: core.YEARLY_DISCOUNT_MONTHS,
        payment_mode: mode, stripe_publishable_key: mode === "stripe" ? String(process.env.STRIPE_PUBLISHABLE_KEY || "").trim() || null : null,
        provider: providerInfo(provider, currency),
        prices,
      };
    }

    // Live Stripe card form (every "add a card" dialog): a SetupIntent with no customer yet. Stripe Elements
    // confirms it in the browser (3-D Secure included); add_card / start_trial then attach the pm_ id to the
    // right customer. Test mode needs no setup.
    if (action === "card_setup") {
      const caller = await guard.requireActiveUser(request);
      // Only people who can add a card somewhere: the target's billing admins when the browser names one
      // (resolveTarget), otherwise an agency owner, platform admin or sub-account admin/owner - the card form
      // (src/lib/billingApi.js cardSetup) sends no target today. Staff / viewers never get a SetupIntent.
      if (data.scope || data.accountId || data.agencyId) await resolveTarget(request, data);
      else if (!(await mayManageSomeBilling(caller))) {
        throw new HttpsError("permission-denied", "Only account admins can add a payment card.");
      }
      await enforceRateLimit("billing_card_setup", caller.uid, 10);
      const p = provider;
      // Razorpay saves methods through payment_method_setup_start / _complete (Checkout), not a card form.
      if (p.name === "razorpay") return { mode: "razorpay" };
      if (p.name !== "stripe" || typeof p.createSetupIntent !== "function") return { mode: "test" };
      const si = await p.createSetupIntent(null);
      return { mode: "stripe", client_secret: si.client_secret, publishable_key: String(process.env.STRIPE_PUBLISHABLE_KEY || "").trim() || null };
    }

    // ---- GST: the platform's own registration and returns (platform admins; Platform Settings). ----
    if (action === "tax_profile" || action === "tax_profile_save" || (action === "gstr1_export" && data.seller === "platform")) {
      await guard.requirePlatformAdmin(request);
      const caller = await guard.requireActiveUser(request);
      if (action === "tax_profile") return svc.getTaxProfile();
      if (action === "tax_profile_save") {
        await enforceRateLimit("billing_tax_profile", caller.uid, 20);
        const out = await svc.saveTaxProfile(data.profile || {}, { by: caller.uid });
        await writeAudit({
          agencyId: "platform", actor: caller, action: "platform.settings_updated", targetType: "billing_config", targetId: "tax_profile",
          documentName: "GST invoices", summary: out.profile?.enabled ? "GST invoices: details saved" : "GST invoices: turned off",
          metadata: { enabled: Boolean(out.profile?.enabled), registration: out.profile?.registration || null },
        }).catch((err) => console.warn("tax_profile audit failed:", err?.message || err));
        return out;
      }
      await enforceRateLimit("billing_gstr1", caller.uid, 10);
      const out = await svc.gstr1Documents("platform", { from: String(data.from || ""), to: String(data.to || "") });
      return { filename: out.filename, base64: zipBase64(out.files), summary: out.summary, warnings: out.warnings };
    }

    // ---- New agencies: free trial length and the founding-member offer (platform admins; Platform Settings). ----
    if (action === "trial_policy" || action === "trial_policy_save") {
      await guard.requirePlatformAdmin(request);
      const caller = await guard.requireActiveUser(request);
      if (action === "trial_policy") {
        return { trial: await svc.trialPolicy({ fresh: true }), founding: await svc.foundingOffer(), limits: { min_days: core.MIN_TRIAL_DAYS, max_days: core.MAX_TRIAL_DAYS, max_seats: core.MAX_FOUNDING_SEATS, default_days: core.TRIAL_DAYS, founding_days: core.FOUNDING_DAYS } };
      }
      await enforceRateLimit("billing_trial_policy", caller.uid, 20);
      const out = await svc.saveTrialPolicy({ trial_days: data.trial_days, founding_enabled: data.founding_enabled, founding_seats: data.founding_seats }, { by: caller.uid });
      if (out.changes.length) {
        await writeAudit({
          agencyId: "platform", actor: caller, action: "platform.settings_updated", targetType: "billing_config", targetId: "trial_policy",
          documentName: "New agency defaults", summary: `New agency defaults: ${out.changes.map((c) => `${c.label} ${c.before} -> ${c.after}`).join("; ")}`,
          changes: out.changes,
        }).catch((err) => console.warn("trial_policy audit failed:", err?.message || err));
      }
      return { trial: out.trial, founding: out.founding };
    }

    const t = await resolveTarget(request, data);
    if (t.scope === "subaccount" && AGENCY_ONLY.has(action)) {
      throw new HttpsError("permission-denied", "This action is only available to the agency.");
    }
    const cardAction = action === "add_card" || action === "payment_method_setup_start";
    await enforceRateLimit(cardAction ? "billing_card" : "billing", t.key, cardAction ? 8 : 60);
    const key = t.key;

    switch (action) {
      case "overview": return svc.getOverview(key);
      case "summary": {
        const acc = await svc.ensureAccount(key);
        const out = await svc.summaryOf(acc); // includes provider: { name, keyId, currency, live, mode, configured, warning }
        if (t.scope === "agency") out.entitlements = await svc.agencyAccess(t.agencyId, acc);
        return { account: out, provider: out.provider };
      }
      // ---- Razorpay Checkout flows. The server computes every amount except a top-up's amount_minor. ----
      case "payment_method_setup_start": return svc.startPaymentMethodSetup(key, { method: data.method ? String(data.method) : "card" });
      case "payment_method_setup_complete": return svc.completePaymentMethodSetup(key, checkoutPayload(data));
      case "top_up_start": {
        if (t.scope === "subaccount") await requireSubWallet(svc, t);
        return svc.startTopUp(key, { amountMinor: data.amount_minor });
      }
      case "top_up_complete": return svc.completeTopUp(key, checkoutPayload(data));
      case "invoice_pay_start": return svc.startInvoicePayment(key, String(data.invoice_id || ""));
      case "invoice_pay_complete": return svc.completeInvoicePayment(key, checkoutPayload(data));
      case "start_trial": return svc.startTrial(key, { planId: data.planId, interval: data.interval || "monthly", card: data.card || null, paymentMethodId: data.paymentMethodId ? String(data.paymentMethodId) : null, founding: data.founding === true });
      case "founding_offer": return svc.foundingOffer();
      case "preview_plan_change": return svc.previewPlanChange(key, { planId: data.planId, interval: data.interval });
      case "subscribe": return svc.subscribe(key, { planId: data.planId, interval: data.interval || "monthly", paymentMethodId: data.paymentMethodId });
      case "cancel": return svc.cancelSubscription(key, { immediately: Boolean(data.immediately), reason: data.reason });
      case "admin_cancel": {
        await guard.requirePlatformAdmin(request);
        return svc.adminCancelSubscription(key, { reason: data.reason, immediately: data.immediately !== false });
      }
      case "pause": return svc.pauseSubscription(key, { reason: data.reason });
      case "resume": return svc.resumeSubscription(key, { admin: guard.isPlatformAdmin(t.caller.profile), planId: data.planId || null, interval: data.interval || null });
      // SaaS client self-service (sub-account admins, from the lock screen / Settings → Billing)
      case "saas_reactivate": return svc.reactivateSaasClient(t.accountId);
      case "saas_cancel": return svc.selfCancelSaasClient(t.accountId);
      case "refund": {
        await guard.requirePlatformAdmin(request);
        return svc.refundSubscription(String(data.invoiceId || ""), { amountCents: data.amountCents, reason: data.reason });
      }
      case "chargeback": {
        await guard.requirePlatformAdmin(request);
        return svc.recordChargeback(key, { chargeId: data.chargeId, amountCents: data.amountCents, reason: data.reason });
      }
      // ---- Platform admin billing tools (B6, B13). Platform admins only; every change is in the account's ledger
      // (BillingAdjustment / BillingEvent) and the agency's audit log with the admin's uid. ----
      case "admin_adjust": {
        await guard.requirePlatformAdmin(request);
        const out = await svc.adminAdjust(key, {
          kind: String(data.kind || ""), amountMinor: data.amount_minor, reason: data.reason, requestId: data.request_id,
          by: { uid: t.caller.uid, email: t.caller.profile?.email || null },
        });
        if (!out.duplicate) {
          const a = out.adjustment;
          await writeAudit({
            agencyId: t.agencyId, subAccountId: t.accountId || undefined, actor: t.caller, action: "billing.adjustment",
            targetType: "billing_account", targetId: key,
            summary: `Platform admin ${a.amount_minor > 0 ? "added" : "removed"} ${fmtMoney(Math.abs(a.amount_minor), a.currency)} ${a.kind === "wallet" ? "wallet balance" : "account credit"}: ${a.reason}`.slice(0, 500),
            metadata: { adjustment_id: a.id, kind: a.kind, amount_minor: a.amount_minor, currency: a.currency, request_id: a.request_id, balance_after_minor: a.balance_after_minor },
          });
        }
        return out;
      }
      case "admin_adjustments": {
        await guard.requirePlatformAdmin(request);
        return { adjustments: await svc.listAdjustments(key) };
      }
      case "admin_reprice": {
        await guard.requirePlatformAdmin(request);
        const reason = String(data.reason || "").trim();
        if (reason.length < 3) throw new HttpsError("invalid-argument", "Give a reason for moving this subscriber to the current price.");
        const out = await svc.repriceSubscription(key, { by: t.caller.uid, reason });
        await writeAudit({
          agencyId: t.agencyId, subAccountId: t.accountId || undefined, actor: t.caller, action: "billing.repriced", targetType: "billing_account", targetId: key,
          summary: `Platform admin moved the subscription to the current price (${out.before.plan_version || "no snapshot"} -> ${out.after.plan_version}): ${reason}`.slice(0, 500),
          metadata: { before: out.before, after: out.after },
        });
        return out;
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
      // ---- GST documents (P6-3): PDFs of invoices / credit notes, the credit-note list, the agency's GSTR-1. ----
      case "credit_notes": return { credit_notes: await svc.listCreditNotes(key) };
      case "invoice_pdf":
      case "credit_note_pdf": {
        const kind = action === "credit_note_pdf" ? "credit_note" : "invoice";
        const doc = await svc.taxDocument(key, kind, String(data.id || ""));
        const acc = await svc.getAccount(key);
        // Who sold it, for invoices without GST: the agency's name for its clients, else the platform's.
        let brand = "";
        if (t.scope === "subaccount") brand = (await db.collection("Agency").doc(String(t.agencyId || "")).get().catch(() => null))?.data()?.name || "";
        else brand = (await svc.getTaxProfile().catch(() => null))?.profile?.name || "Nirantar CRM";
        const pdf = billingDocumentPdf(kind, doc, { brand, buyerName: acc?.billing_details?.legal_name || acc?.billing_details?.name || "" });
        return { filename: pdfFile(kind === "credit_note" ? doc.number : doc.tax_number || doc.number), base64: pdf.toString("base64") };
      }
      case "gstr1_export": {
        // The agency as a seller: its GST invoices and credit notes to its own clients (SaaS plans, client wallets).
        await enforceRateLimit("billing_gstr1", key, 10);
        const out = await svc.gstr1Documents(`agency_${t.agencyId}`, { from: String(data.from || ""), to: String(data.to || "") });
        return { filename: out.filename, base64: zipBase64(out.files), summary: out.summary, warnings: out.warnings };
      }
      case "top_up": {
        // Same rule as top_up_start: a sub-account whose usage the agency pays has no wallet of its own to fund.
        if (t.scope === "subaccount") await requireSubWallet(svc, t);
        return svc.topUp(key, { amountCents: data.amountCents, paymentMethodId: data.paymentMethodId });
      }
      case "auto_recharge": return svc.setAutoRecharge(key, data.settings || {});
      case "wallet_options": {
        // The spend block ("pause sending at zero") is a credit decision of whoever issues the wallet: the agency for
        // its sub-accounts, the platform for agencies. Never the wallet's own users (audit 02-D6, decision D7).
        if (data.options && typeof data.options.block_on_empty === "boolean" && !mayExtendCredit(t)) {
          throw new HttpsError("permission-denied", t.scope === "agency"
            ? "Only the platform can let the agency wallet go below zero."
            : "Only your agency can let this wallet go below zero.");
        }
        return svc.setWalletOptions(key, data.options || {});
      }
      case "transactions": {
        const page = await svc.listLedger(key, { limit: Math.min(Number(data.limit) || 100, 500), cursor: data.cursor ? String(data.cursor) : null, hideAgencyCost: !agencyWide(t) });
        return page; // { transactions, next_cursor }
      }
      case "transactions_csv": {
        await enforceRateLimit("billing_export", t.key, 6);
        return svc.exportLedgerCsv(key, { hideAgencyCost: !agencyWide(t) });
      }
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
      case "stripe_connect": {
        // Live Stripe: send the agency through Stripe Connect OAuth. Test mode: the simulated connection.
        // (Razorpay: refused by the service until Partner / Embedded Payments onboarding is built.)
        if (provider.name === "stripe" && provider.configured) {
          const acc = await svc.ensureAccount(key);
          return require("../wave/payments").agencyStripeConnectUrl(request, key, { email: acc.billing_details?.email || "", businessName: data.businessName || acc.billing_details?.name || "" });
        }
        return svc.connectStripe(key, { businessName: data.businessName });
      }
      case "stripe_disconnect": return svc.disconnectStripe(key);
      case "sandbox":
        // Time-travel and free credit are test tools: platform admins only. (Wallet credit pays for real
        // Twilio/SendGrid usage, so letting an agency owner grant themselves credit is a money leak.)
        if (!guard.isPlatformAdmin(t.caller.profile)) throw new HttpsError("permission-denied", "Sandbox tools are limited to platform admins.");
        if (provider.name !== "mock") throw new HttpsError("failed-precondition", "The sandbox only runs in test mode (BILLING_PROVIDER=mock), never against real payments.");
        return runSandbox(svc, t, data);
      default: throw new HttpsError("invalid-argument", `Unknown billing action "${action}".`);
    }
  })
);

/** Platform admins, and the owners of the target's agency: they see the agency's own cost on ledger rows. */
const agencyWide = (t) => {
  const p = t.caller?.profile || {};
  return guard.isPlatformAdmin(p) || (guard.isAgencyOwner(p) && p.agency_id === t.agencyId);
};
/** Who may switch a wallet's spend block off: the platform for agency wallets, the agency (or platform) for sub-accounts. */
const mayExtendCredit = (t) => {
  const p = t.caller?.profile || {};
  if (guard.isPlatformAdmin(p)) return true;
  return t.scope === "subaccount" && guard.isAgencyOwner(p) && p.agency_id === t.agencyId;
};

/** A sub-account tops up its own wallet only when that wallet pays for its usage (rebilling / SaaS plan rebilling). */
async function requireSubWallet(svc, t) {
  const payer = await svc.payerFor(t.accountId);
  if (!payer?.rebill) throw new HttpsError("failed-precondition", "This account's usage is paid from the agency wallet, so it has no wallet to top up.");
}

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
      // As if it ran on the platform's own provider account; usage that the D3 rule leaves to the customer's own
      // Twilio (no platform telephony) is still recorded with charge 0 (whoPays.js).
      return svc.recordUsage({ accountId, category: String(data.category || ""), units, meta: { simulated: true }, account: "platform" });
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
    const agencyWide = guard.isPlatformAdmin(p) || (guard.isAgencyOwner(p) && p.agency_id === agencyId);
    // GHL: a paused sub-account locks out its own users; agency admins can still open it (with a banner).
    if (res.account_paused && !agencyWide && res.state !== "restricted") {
      res.state = "restricted";
      res.lock_reason = res.account_lifecycle === "pending_deletion" ? "subaccount_deleted" : "subaccount_paused";
    }
    // Agency users see the agency's own lock; sub-account users get "contact your agency".
    if (!agencyWide && res.state === "setup_required") { res.state = "restricted"; res.lock_reason = "agency_inactive"; }
    if (!agencyWide && res.state === "restricted" && !String(res.lock_reason || "").startsWith("saas_") && !String(res.lock_reason || "").startsWith("subaccount_")) {
      res.lock_reason = "agency_inactive";
    }
    // Only an account admin can pay for a locked SaaS client.
    res.can_manage_billing = agencyWide || (Boolean(accountId) && guard.isSubAccountAdmin(p, accountId));
    if (!res.can_manage_billing && accountId) res.can_manage_billing = guard.isSubAccountOwnerOf(await guard.loadSubAccount(accountId), caller.uid);
    return { ...res, platform_admin: guard.isPlatformAdmin(p), agency_wide: agencyWide };
  })
);

/**
 * Agency actions on one sub-account (GHL Manage Client → Actions): pause / resume, and
 * delete with a 24-hour undo. Agency owners of that agency and platform admins only.
 */
const subAccountLifecycle = onCall(
  { maxInstances: 2 }, // rare agency action; keeps the regional CPU quota free
  wrap(async (request) => {
    const data = request.data || {};
    const accountId = String(data.accountId || "");
    if (!accountId) throw new HttpsError("invalid-argument", "accountId is required.");
    const sub = await guard.loadSubAccount(accountId);
    if (!sub) throw new HttpsError("not-found", "Sub-account not found.");
    const caller = await guard.requireActiveUser(request);
    await guard.requireAgencyOwner(request, sub.agency_id);
    await enforceRateLimit("subaccount_lifecycle", sub.agency_id, 30);
    const lc = billingService().lifecycle;
    switch (data.action) {
      case "pause": return lc.pauseSubAccount(accountId, { by: caller.uid, reason: data.reason });
      case "resume": return lc.resumeSubAccount(accountId);
      // Same path as a deletion asked for inside the sub-account (dataRights/deletion.js): refused while a call
      // recording is on legal hold, written to the audit log, and the other agency owners are told.
      // Recorded as the agency's deletion (deletion_scope "agency"): the workspace's own admins cannot undo it.
      case "delete": return require("../dataRights/api").deletionService().requestWorkspaceDeletion({ sub, caller, agencyWide: true, requireName: false });
      case "undo_delete": return require("../dataRights/api").deletionService().undoWorkspaceDeletion({ sub, caller, agencyWide: true });
      default: throw new HttpsError("invalid-argument", "Unknown action.");
    }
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
        return { plans, subscriptions, stats, stripe_connect: sums.stripe_connect, entitlements: sums.entitlements, rebilling: sums.rebilling, sub_accounts: subAccounts, saas_settings: sums.saas_settings };
      }
      case "save_plan": return svc.saveSaasPlan(agencyId, data.plan || {}, data.planId || null);
      case "delete_plan": return svc.deleteSaasPlan(agencyId, String(data.planId || ""));
      case "create_client": return svc.createSaasClient(agencyId, {
        planId: data.planId, interval: data.interval, client: data.client, card: data.card, subAccountId: data.subAccountId || null,
        createdBy: caller.uid,
        // B16: one sign-up per "add client" form, so a retried request never creates a second client.
        requestId: data.request_id ? String(data.request_id).slice(0, 100) : null,
      });
      case "subscription_action": return svc.saasSubscriptionAction(agencyId, String(data.subscriptionId || ""), String(data.op || ""));
      case "settings": return svc.setSaasSettings(agencyId, data.settings || {});
      default: throw new HttpsError("invalid-argument", "Unknown SaaS action.");
    }
  })
);

// ------------------------------------------------------------- payments ----
async function paymentsTarget(request, accountId) {
  const accId = await guard.requireAccountAccess(request, accountId);
  const caller = await guard.requireActiveUser(request);
  const p = caller.profile;
  // Admins always have Payments, even when an old staff entry for this sub-account is still on their profile (someone
  // promoted to platform admin or agency owner), as in guard.staffCan.
  if (guard.isPlatformAdmin(p) || guard.isSubAccountAdmin(p, accId)) return accId;
  const sub = await guard.loadSubAccount(accId);
  if ((guard.isAgencyOwner(p) && sub?.agency_id && p.agency_id === sub.agency_id) || guard.isSubAccountOwnerOf(sub, caller.uid)) return accId;
  // Role and permissions for THIS sub-account (subaccount_access[acc]) win over the account-wide ones, as in guard.staffCan.
  const scoped = p.subaccount_access?.[accId];
  const roleHere = scoped?.role || p.role;
  const payPerm = ((scoped && scoped.permissions) || p.permissions || {}).payments;
  if (roleHere === "viewer") throw new HttpsError("permission-denied", "Viewers cannot use Payments.");
  if (roleHere === "staff" && (payPerm === false || payPerm?.enabled === false)) throw new HttpsError("permission-denied", "Payments is disabled for your user.");
  return accId;
}

const payments = onCall(
  wrap(async (request) => {
    const data = request.data || {};
    const accountId = await paymentsTarget(request, data.accountId);
    await enforceRateLimit("payments", accountId, 120);
    if (!["connect", "disconnect"].includes(data.action)) {
      const who = await guard.requireActiveUser(request);
      guard.assertPaymentsAction({ ...who.profile, uid: who.uid }, accountId, data.action, await guard.loadSubAccount(accountId));
    }
    const svc = paymentsService();
    const b = billingService();
    const key = `sub_${accountId}`;
    // Audit log: invoices this call writes are stamped with the caller (payments.js auditStamp), so the PayInvoice
    // trigger names them instead of "System"; a deleted invoice gets its entry here.
    const caller = await guard.requireActiveUser(request);
    const sub = await guard.loadSubAccountFor(request, accountId);
    const actor = auditContext.callerActor(caller, { tenantAgencyId: sub?.agency_id || null });
    if (data.action === "delete" && String(data.type) === "invoice" && data.id) {
      const inv = await db.collection("PayInvoice").doc(String(data.id)).get().catch(() => null);
      const out = await svc.remove(String(data.type), accountId, String(data.id || ""));
      if (inv?.exists && inv.data().account_id === accountId) {
        const d = inv.data();
        await writeAudit({
          agencyId: sub?.agency_id || null, subAccountId: accountId, actor, action: "invoice.deleted", module: "payments", targetType: "PayInvoice",
          documentId: inv.id, documentName: `Invoice ${d.number || inv.id}${d.contact_name ? ` - ${d.contact_name}` : ""}`, summary: "Invoice deleted", request,
        });
      }
      return out;
    }
    return auditContext.runAs(actor, () => paymentsAction({ request, data, accountId, svc, b, key }));
  })
);

/** The payments callable's actions (run inside the caller's audit context). */
async function paymentsAction({ request, data, accountId, svc, b, key }) {
  {
    switch (data.action) {
      case "status": {
        const acc = await b.ensureAccount(key);
        return { stripe_connect: acc.stripe_connect || { connected: false }, stats: await svc.stats(accountId) };
      }
      case "connect":
      case "disconnect": {
        const caller = await guard.requireActiveUser(request);
        const pr = caller.profile;
        const subForConnect = await guard.loadSubAccount(accountId);
        if (!(guard.isPlatformAdmin(pr) || (guard.isAgencyOwner(pr) && pr.agency_id === subForConnect?.agency_id) || guard.isSubAccountAdmin(pr, accountId) || guard.isSubAccountOwnerOf(subForConnect, caller.uid))) throw new HttpsError("permission-denied", "Only admins can connect or disconnect Stripe.");
        // B14: "connect" used to switch test mode on directly, past every guard. It now goes through the Payments
        // module's own test-mode switch, which refuses when live Stripe can be connected or the account is live.
        return data.action === "connect" ? svc.mockConnect(accountId) : b.disconnectStripe(key);
      }
      case "list": return { items: await svc.list(String(data.type), accountId) };
      case "save": return svc.save(String(data.type), accountId, data.item || {}, data.id || null);
      case "delete": return svc.remove(String(data.type), accountId, String(data.id || ""));
      case "invoice_action": return svc.invoiceAction(accountId, String(data.id || ""), String(data.op || ""), data.payload || {});
      case "manual_payment": return svc.recordManual(accountId, data.item || {});
      case "refund": return svc.refund(accountId, String(data.id || ""));
      case "cancel_subscription": return svc.cancelSubscription(accountId, String(data.id || ""));
      default: throw new HttpsError("invalid-argument", "Unknown payments action.");
    }
  }
}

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
/**
 * Daily renewals + dunning (B7): pages through every billable account ordered by id (no 500 cap), each renewal under
 * the account's lease with a deterministic invoice per period, so an overlapping run, a retry or a crash cannot charge
 * twice. It stops at ~8 minutes of the 9-minute timeout and resumes from the stored cursor on the next run.
 */
const TICK_BUDGET_MS = 8 * 60 * 1000;
const billingTick = onSchedule({ schedule: "every day 02:00", timeZone: "Asia/Kolkata", timeoutSeconds: 540, memory: "512MiB", maxInstances: 1, retryCount: 0, ...billingSecretOptions() }, async () => {
  const started = Date.now();
  const stateRef = db.collection("BillingConfig").doc("tick_state");
  const state = (await stateRef.get()).data() || {};
  // The cursor is saved after every page, so a run that is killed mid-way resumes near where it stopped.
  const onPage = (cursor) => stateRef.set({ ...state, cursor, last_page_at: new Date().toISOString() });
  const out = await billingService().tick(undefined, { deadline: started + TICK_BUDGET_MS, cursor: state.cursor || null, onPage });
  await stateRef.set({
    cursor: out.complete ? null : out.cursor, complete: out.complete, last_run_at: new Date(started).toISOString(),
    last_checked: out.checked, last_changed: out.results.length, provider_unavailable: Boolean(out.provider_unavailable),
  });
  console.log("[billingTick]", JSON.stringify({ checked: out.checked, changed: out.results.length, complete: out.complete, ms: Date.now() - started }));
});

/**
 * Every 10 minutes (B4 / B5 backstop): posts usage queued under contention, finishes roll-ups the hot path left
 * pending, finalizes prepaid sends never captured, and retries auto-recharges whose back-off is over (with Razorpay
 * nothing else would: a blocked wallet sees no more debits to trigger one). Bound to the Razorpay secrets like
 * billingTick, because a recharge charges the saved mandate.
 */
const SWEEP_BUDGET_MS = 4 * 60 * 1000;
const billingUsageSweep = onSchedule({ schedule: "every 10 minutes", timeZone: "Asia/Kolkata", timeoutSeconds: 300, memory: "256MiB", maxInstances: 1, retryCount: 0, ...billingSecretOptions() }, async () => {
  const started = Date.now();
  const out = await billingService().sweepUsage({ deadline: started + SWEEP_BUDGET_MS });
  console.log("[billingUsageSweep]", JSON.stringify({ ...out, ms: Date.now() - started }));
});

/** Daily: purge sub-accounts past their undo window, deletion reminders, purge expired agencies. */
const lifecycleTick = onSchedule({ schedule: "every day 03:00", timeZone: "Asia/Kolkata", maxInstances: 1, timeoutSeconds: 540 }, async () => {
  const out = await billingService().lifecycle.tick();
  console.log("[lifecycleTick]", JSON.stringify(out));
});

// -------------------------------------------------------------- webhook ----
/**
 * Verifies a Stripe-style `Stripe-Signature: t=<unix>,v1=<hex hmac>` header: HMAC-SHA256 of
 * "<t>.<raw body>" with BILLING_WEBHOOK_SECRET (Stripe's whsec_... works as-is), constant-time
 * compare, 5-minute replay tolerance. Without it anyone could POST "payment succeeded".
 */
function verifyWebhookSignature(rawBody, header, secret, now = Date.now(), toleranceSec = 300) {
  if (!secret || !header || !rawBody) return false;
  const crypto = require("node:crypto");
  const parts = Object.fromEntries(String(header).split(",").map((kv) => { const i = kv.indexOf("="); return [kv.slice(0, i).trim(), kv.slice(i + 1).trim()]; }));
  const t = Number(parts.t);
  const sigs = String(header).split(",").filter((kv) => kv.trim().startsWith("v1=")).map((kv) => kv.trim().slice(3));
  if (!Number.isFinite(t) || !sigs.length) return false;
  if (Math.abs(now / 1000 - t) > toleranceSec) return false;
  const expected = crypto.createHmac("sha256", secret).update(`${t}.${rawBody}`).digest("hex");
  const exp = Buffer.from(expected, "hex");
  return sigs.some((s) => {
    const got = Buffer.from(/^[a-f0-9]+$/i.test(s) ? s : "", "hex");
    return got.length === exp.length && crypto.timingSafeEqual(got, exp);
  });
}

const stripeWebhook = onRequest(async (req, res) => {
  if (req.method !== "POST") {
    res.status(405).send("Method Not Allowed");
    return;
  }
  const secret = process.env.BILLING_WEBHOOK_SECRET || "";
  if (!secret) {
    console.error("[stripeWebhook] BILLING_WEBHOOK_SECRET is not set - refusing unsigned webhooks.");
    res.status(503).send("Webhook not configured");
    return;
  }
  const raw = req.rawBody ? req.rawBody.toString("utf8") : "";
  if (!verifyWebhookSignature(raw, req.get ? req.get("stripe-signature") : req.headers?.["stripe-signature"], secret)) {
    res.status(400).send("Invalid signature");
    return;
  }
  try {
    const event = JSON.parse(raw);
    const svc = billingService();
    const result = await svc.processWebhookEvent(event);
    res.status(200).json(result);
  } catch (err) {
    console.error("[stripeWebhook] error:", err.message);
    res.status(400).send(`Webhook Error: ${err.message}`);
  }
});

/**
 * True when a wallet debit just took this account below its auto-recharge threshold and no recharge is running.
 * With Razorpay the send / usage functions cannot charge (they do not hold the Razorpay secret), so the recharge starts
 * here; the mock and Stripe still recharge inline from the send path.
 */
function needsTriggeredRecharge(before, after) {
  const ar = after?.wallet?.auto_recharge;
  if (!ar?.enabled || after.auto_recharge_state?.pending_invoice) return false;
  const bal = after.wallet?.balance_micros || 0;
  const prev = before?.wallet?.balance_micros;
  return bal < (Number(ar.threshold_cents) || 0) * core.MICROS_PER_CENT && (prev === undefined || prev > bal);
}

/** Keeps Agency / SubAccount `billing_locked` in step with every billing change (read by firestore.rules). */
const billingLockMirror = require("firebase-functions/v2/firestore").onDocumentWritten({ document: "BillingAccount/{key}", retry: false, ...billingSecretOptions() }, async (event) => {
  const before = event.data?.before?.data?.();
  const after = event.data?.after?.data?.();
  if (!after) return;
  const p = getPaymentProvider();
  if (p.name === "razorpay" && p.configured && needsTriggeredRecharge(before, after)) {
    await billingService().maybeAutoRecharge(event.params.key).catch((err) => console.warn("[billingLockMirror] auto-recharge", event.params.key, err.message));
  }
  // Wallet movements don't change the lock: skip the extra reads on every usage write.
  if (before && before.status === after.status && before.plan_kind === after.plan_kind && before.saas_plan_id === after.saas_plan_id
      && before.current_period_end === after.current_period_end && before.past_due_since === after.past_due_since && before.trial_end === after.trial_end) return;
  try {
    await billingService().syncBillingLock(event.params.key);
  } catch (err) {
    console.warn("[billingLockMirror]", event.params.key, err.message);
  }
});

/** Razorpay webhooks (us-central1, raw-body signature check): see razorpayWebhook.js. */
const razorpayWebhook = require("./razorpayWebhook").createRazorpayWebhookFunction();

module.exports = { billing, saas, payments, publicPayments, billingTick, billingUsageSweep, lifecycleTick, billingLockMirror, billingService, access, createSubAccount, subAccountLifecycle, stripeWebhook, razorpayWebhook, verifyWebhookSignature, needsTriggeredRecharge, _paymentsTarget: paymentsTarget };
