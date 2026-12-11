/**
 * Platform billing API (inside the authenticated /v1 scope of src/app.js).
 *
 *   POST /v1/callables/billing   { action, scope, agencyId | accountId, ... }   the `billing` callable, same actions /
 *   POST /v1/callables/access    { agencyId?, accountId? }                      answers (src/lib/billingApi.js routes
 *                                                                               them here with VITE_BILLING_BACKEND)
 *   Platform admin (REST):
 *   GET  /v1/admin/billing/accounts?status=&agency_id=&limit=                   list
 *   GET  /v1/admin/billing/accounts/:key                                        summary, invoices, ledger, events
 *   POST /v1/admin/billing/accounts/:key/top-up        { amount_minor, method, reference, request_id }
 *   POST /v1/admin/billing/accounts/:key/adjust        { kind: wallet|credit, amount_minor, reason, request_id }
 *   POST /v1/admin/billing/accounts/:key/plan          { status?, plan_id?, interval?, period_end?, trial_end?, reason }
 *   POST /v1/admin/billing/accounts/:key/invoices      { lines: [{ description, amount_cents }], description, due_days, request_id }
 *   POST /v1/admin/billing/invoices/:id/pay            { method, reference }            (records a bank transfer / UPI / cheque)
 *   POST /v1/admin/billing/invoices/:id/void           { reason }
 *   GET  /v1/admin/billing/invoices/:id/pdf
 *   POST /v1/admin/billing/agencies/:agencyId/suspend  { suspended, reason }
 *   GET  /v1/admin/billing/config/:id | PUT { data }   prices, usage_policy, trial_policy, tax_profile
 *   GET  /v1/admin/billing/notices?status=             billing e-mails (pending / sent / failed)
 *   POST /v1/admin/billing/sweep                       run the daily sweep now (normally the worker, 02:00 IST)
 * Usage metering for other modules: src/billing/hooks.js (recordUsage / authorizeUsage / voidUsage / assertCanSend).
 */
import { BRAND } from "../lib/brand.js";
import { checkActiveUser, checkAccountAccess, isAdminOf, isAgencyOwner, isPlatformAdmin } from "../auth/permissions.js";
import { STATUS_OF, core, gst } from "./core.js";
import * as svc from "./service.js";
import { getUsage } from "./metering.js";
import { getConfig, setConfig, accountFromRow, ensureAccount, agencyKey, subKey } from "./accounts.js";
import { getInvoice, listInvoices, payInvoice, voidInvoice, invoicePdf, invoiceView } from "./invoices.js";
import { syncBillingLock } from "./locks.js";
import { billingSweep } from "./lifecycle.js";

const AGENCY_ONLY = new Set(["start_trial", "switch_trial", "subscribe", "preview_plan_change", "cancel", "resume", "pause", "admin_cancel", "set_addon", "set_rebilling", "events", "sandbox", "gstr1_export"]);
const CONFIG_IDS = new Set(["prices", "usage_policy", "trial_policy", "tax_profile"]);
const KEY_RE = /^(agency|sub)_[A-Za-z0-9_-]{1,128}$/;

export function billingRoutes(api, { pool, identity, HttpError, now = () => Date.now(), brand = BRAND.name, appUrl = "", storePdf = null }) {
  /** invoicePdf + a stored copy under billing/invoices/<id>.pdf (files module) with a signed link. */
  const pdfOf = async (inv) => {
    const out = invoicePdf(inv, { brand, buyerName: inv.gst?.buyer?.name || "" });
    const url = storePdf ? await storePdf(`billing/invoices/${inv.id}.pdf`, Buffer.from(out.base64, "base64")) : null;
    return url ? { ...out, url } : out;
  };
  const fail = (err) => {
    if (err?.name === "BillingError") throw new HttpError(STATUS_OF[err.code] || 400, err.code, err.message);
    throw err;
  };
  const run = (fn) => async (req) => { try { return await fn(req); } catch (err) { return fail(err); } };

  async function caller(req, accountId = null) {
    const { profile, subAccount } = await identity.loadAccess(req.uid, accountId);
    const r = checkActiveUser(req.token, profile);
    if (!r.ok) throw new HttpError(r.status, r.code, r.message);
    return { uid: req.uid, profile, subAccount };
  }
  async function platformAdmin(req) {
    const c = await caller(req);
    if (!isPlatformAdmin(c.profile)) throw new HttpError(403, "permission-denied", "Only platform admins can do this.");
    return c;
  }

  /** api.js resolveTarget: agency owners of the agency (platform admins any); sub-account admins / owners. */
  async function resolveTarget(req, data) {
    if (data.scope === "subaccount") {
      const c = await caller(req, String(data.accountId || ""));
      const acc = checkAccountAccess({ uid: c.uid, profile: c.profile, accountId: String(data.accountId || ""), subAccount: c.subAccount });
      if (!acc.ok) throw new HttpError(acc.status, acc.code, acc.message);
      if (!isAdminOf(c.profile, c.uid, data.accountId, c.subAccount)) throw new HttpError(403, "permission-denied", "Only account admins can manage billing.");
      return { scope: "subaccount", key: subKey(data.accountId), agencyId: c.subAccount.agency_id || null, accountId: data.accountId, caller: c };
    }
    const c = await caller(req);
    const p = c.profile;
    const agencyId = isPlatformAdmin(p) ? String(data.agencyId || p.agency_id || "") : p.agency_id;
    if (!agencyId) throw new HttpError(400, "failed-precondition", "No agency selected.");
    if (!isPlatformAdmin(p) && !(isAgencyOwner(p) && p.agency_id === agencyId)) throw new HttpError(403, "permission-denied", "Only the agency owner can manage billing.");
    return { scope: "agency", key: agencyKey(agencyId), agencyId, accountId: null, caller: c };
  }
  const agencyWide = (t) => t.scope === "agency" || isPlatformAdmin(t.caller.profile) || (isAgencyOwner(t.caller.profile) && t.caller.profile.agency_id === t.agencyId);

  async function billingCallable(req) {
    const data = req.body || {};
    const action = String(data.action || "");
    const at = now();
    if (action === "catalog") { await caller(req); return svc.catalog(pool, at); }
    if (action === "card_setup") return { mode: "manual" };
    if (["tax_profile", "tax_profile_save", "trial_policy", "trial_policy_save"].includes(action)) {
      const c = await platformAdmin(req);
      if (action === "tax_profile") return { profile: await getConfig(pool, "tax_profile"), states: gst.STATES, rates: gst.GST_RATES, default_sac: gst.DEFAULT_SAC };
      if (action === "tax_profile_save") return svc.saveTaxProfile(pool, data.profile || {}, { by: c.uid });
      if (action === "trial_policy") return { trial: { trial_days: core.trialDaysOf((await getConfig(pool, "trial_policy"))?.trial_days) }, founding: { enabled: false, seats: 0, claimed: 0 }, limits: { min_days: core.MIN_TRIAL_DAYS, max_days: core.MAX_TRIAL_DAYS, max_seats: core.MAX_FOUNDING_SEATS, default_days: core.TRIAL_DAYS, founding_days: core.FOUNDING_DAYS } };
      return svc.saveTrialPolicy(pool, { trial_days: data.trial_days }, { by: c.uid });
    }
    const t = await resolveTarget(req, data);
    if (t.scope === "subaccount" && AGENCY_ONLY.has(action)) throw new HttpError(403, "permission-denied", "This action is only available to the agency.");
    const key = t.key;
    const admin = isPlatformAdmin(t.caller.profile);
    switch (action) {
      case "overview": return svc.overview(pool, key, at);
      case "summary": {
        const acc = await ensureAccount(pool, key, at);
        const out = await svc.summaryOf(pool, acc, at);
        if (t.scope === "agency") out.entitlements = await svc.agencyAccess(pool, t.agencyId, acc, at);
        return { account: out, provider: out.provider };
      }
      case "start_trial": return svc.startTrial(pool, key, { planId: data.planId, interval: data.interval || "monthly", now: at });
      case "subscribe": return svc.subscribe(pool, key, { planId: data.planId, interval: data.interval || "monthly", by: t.caller.uid, now: at });
      case "switch_trial": return svc.switchTrial(pool, key, { planId: data.planId, interval: data.interval || "monthly", preview: data.preview === true, now: at });
      case "preview_plan_change": return svc.previewPlanChange(pool, key, { planId: data.planId, interval: data.interval || "monthly", now: at });
      case "cancel": return svc.cancelSubscription(pool, key, { immediately: Boolean(data.immediately), reason: data.reason || "user_canceled", now: at });
      case "admin_cancel": if (!admin) throw new HttpError(403, "permission-denied", "Only platform admins can do this."); return svc.cancelSubscription(pool, key, { immediately: data.immediately !== false, reason: data.reason || "admin_action", now: at });
      case "resume": return svc.resumeSubscription(pool, key, { now: at });
      case "set_rebilling": return svc.setRebilling(pool, key, data.settings || {}, at);
      case "auto_recharge": return svc.setAutoRecharge(pool, key, data.settings || {}, at);
      case "wallet_options": {
        const o = data.options || {};
        // The spend block is a credit decision of whoever issues the wallet: the platform for agencies, the agency for its sub-accounts.
        if (typeof o.block_on_empty === "boolean" && !(admin || (t.scope === "subaccount" && agencyWide(t)))) {
          throw new HttpError(403, "permission-denied", t.scope === "agency" ? "Only the platform can let the agency wallet go below zero." : "Only your agency can let this wallet go below zero.");
        }
        return svc.setWalletOptions(pool, key, o, at);
      }
      case "update_details": return svc.updateBillingDetails(pool, key, data.details || {}, at);
      case "invoices": return { invoices: (await listInvoices(pool, key)).map(invoiceView) };
      case "invoice_pdf": {
        const inv = await getInvoice(pool, String(data.invoice_id || data.id || ""));
        if (!inv || inv.account_key !== key) throw new HttpError(404, "not-found", "Invoice not found.");
        return pdfOf(inv);
      }
      case "credit_notes": return { credit_notes: [] };
      case "transactions": return svc.listLedger(pool, key, { limit: data.limit, cursor: data.cursor || null, hideAgencyCost: !agencyWide(t) });
      case "usage": {
        if (!t.agencyId) throw new HttpError(400, "failed-precondition", "No agency for this account.");
        const periods = await getUsage(pool, t.agencyId, { periods: Math.min(Number(data.periods) || 6, 12), accountId: t.scope === "subaccount" ? t.accountId : null, now: at });
        const names = {};
        if (t.scope === "agency") {
          const ids = [...new Set(periods.flatMap((p) => Object.keys(p.by_account || {})))];
          if (ids.length) for (const r of (await pool.query("SELECT id, name FROM sub_accounts WHERE id = ANY($1::text[])", [ids])).rows) names[r.id] = r.name || r.id;
          for (const id of ids) names[id] ||= "(deleted)";
        }
        return { periods, names };
      }
      case "events": return { events: await svc.listEvents(pool, t.agencyId) };
      case "retry_payment": {
        const open = (await listInvoices(pool, key)).find((i) => ["open", "pending", "requires_action"].includes(i.status));
        return { ok: false, status: open ? "payment_due" : "nothing_due", invoice: open ? invoiceView(open) : null, message: "Online payments are not connected yet. Pay the invoice by bank transfer; the platform records it." };
      }
      case "admin_adjust": {
        if (!admin) throw new HttpError(403, "permission-denied", "Only platform admins can do this.");
        return svc.adminAdjust(pool, key, { kind: String(data.kind || ""), amountMinor: data.amount_minor, reason: data.reason, requestId: data.request_id, by: { uid: t.caller.uid, email: t.caller.profile?.email || null } }, at);
      }
      case "admin_adjustments": {
        if (!admin) throw new HttpError(403, "permission-denied", "Only platform admins can do this.");
        const { rows } = await pool.query("SELECT data FROM billing_events WHERE account_key = $1 AND type = 'admin.adjustment' ORDER BY id DESC LIMIT 50", [key]);
        return { adjustments: rows.map((r) => r.data) };
      }
      case "top_up": case "top_up_start": case "invoice_pay_start": case "payment_method_setup_start": case "add_card":
        throw new HttpError(400, "failed-precondition", "Online payments are not connected yet. Pay by bank transfer / UPI; the platform records the payment and your wallet or invoice is updated.");
      default:
        throw new HttpError(400, "unimplemented", "That isn't available yet. Contact support if you need it.");
    }
  }

  /** The `access` callable (api.js access). */
  async function accessCallable(req) {
    const data = req.body || {};
    const c = await caller(req, data.accountId ? String(data.accountId) : null);
    const p = c.profile;
    if (isPlatformAdmin(p) && !data.agencyId && !data.accountId) return { platform_admin: true, state: "ok", features: {}, modules: {}, limits: {}, addons: [] };
    let agencyId = p.agency_id;
    let accountId = null;
    if (data.accountId) {
      const a = checkAccountAccess({ uid: c.uid, profile: p, accountId: String(data.accountId), subAccount: c.subAccount });
      if (!a.ok) throw new HttpError(a.status, a.code, a.message);
      accountId = String(data.accountId);
      agencyId = c.subAccount.agency_id;
    } else if (isPlatformAdmin(p)) agencyId = String(data.agencyId || "");
    if (!agencyId) return { state: "ok", no_agency: true, features: {}, modules: {}, limits: {}, addons: [] };
    const res = await svc.getAccess(pool, { agencyId, accountId, now: now() });
    const wide = isPlatformAdmin(p) || (isAgencyOwner(p) && p.agency_id === agencyId);
    if (res.account_paused && !wide && res.state !== "restricted") {
      res.state = "restricted";
      res.lock_reason = res.account_lifecycle === "pending_deletion" ? "subaccount_deleted" : "subaccount_paused";
    }
    if (!wide && res.state === "setup_required") { res.state = "restricted"; res.lock_reason = "agency_inactive"; }
    if (!wide && res.state === "restricted" && !String(res.lock_reason || "").startsWith("saas_") && !String(res.lock_reason || "").startsWith("subaccount_")) res.lock_reason = "agency_inactive";
    res.can_manage_billing = wide || (Boolean(accountId) && isAdminOf(p, c.uid, accountId, c.subAccount));
    if (!accountId && wide) {
      const { rows } = await pool.query(
        `SELECT (SELECT count(*) FROM sub_accounts WHERE agency_id = $1)::int AS subs,
                (SELECT count(*) FROM users WHERE agency_id = $1 AND coalesce(status, 'active') = 'active')::int AS users`,
        [agencyId],
      );
      res.usage = { sub_accounts: rows[0].subs, users: rows[0].users };
    }
    return { ...res, platform_admin: isPlatformAdmin(p), agency_wide: wide };
  }

  api.post("/callables/billing", run(billingCallable));
  api.post("/callables/access", run(accessCallable));

  /* ---- platform admin ------------------------------------------------------------------------------------------ */
  const keyParam = (req) => {
    const k = String(req.params.key || "");
    if (!KEY_RE.test(k)) throw new HttpError(400, "invalid-argument", "Unknown billing account.");
    return k;
  };
  const reqId = (req) => String(req.body?.request_id || req.headers["idempotency-key"] || "");

  api.get("/admin/billing/accounts", run(async (req) => {
    await platformAdmin(req);
    const q = req.query || {};
    const lim = Math.min(Number(q.limit) || 200, 1000);
    const { rows } = await pool.query(
      `SELECT * FROM billing_accounts WHERE ($1::text IS NULL OR status = $1) AND ($2::text IS NULL OR agency_id = $2) ORDER BY updated_at DESC LIMIT $3`,
      [q.status || null, q.agency_id || null, lim],
    );
    const at = now();
    return { accounts: await Promise.all(rows.map((r) => svc.summaryOf(pool, accountFromRow(r), at))) };
  }));
  api.get("/admin/billing/accounts/:key", run(async (req) => {
    await platformAdmin(req);
    const key = keyParam(req);
    const acc = await ensureAccount(pool, key, now());
    const [invoices, ledger, events] = await Promise.all([listInvoices(pool, key, { limit: 100 }), svc.listLedger(pool, key, { limit: 50 }), acc.agency_id ? svc.listEvents(pool, acc.agency_id, 50) : []]);
    return { account: await svc.summaryOf(pool, acc, now()), access: core.accessFor(acc, now()), invoices: invoices.map(invoiceView), ledger: ledger.transactions, events };
  }));
  api.post("/admin/billing/accounts/:key/top-up", run(async (req) => {
    const c = await platformAdmin(req);
    return svc.recordTopUp(pool, keyParam(req), { amountMinor: req.body?.amount_minor, method: req.body?.method || "bank_transfer", reference: req.body?.reference || "", requestId: reqId(req), by: c.uid }, now());
  }));
  api.post("/admin/billing/accounts/:key/adjust", run(async (req) => {
    const c = await platformAdmin(req);
    return svc.adminAdjust(pool, keyParam(req), { kind: req.body?.kind, amountMinor: req.body?.amount_minor, reason: req.body?.reason, requestId: reqId(req), by: { uid: c.uid } }, now());
  }));
  api.post("/admin/billing/accounts/:key/plan", run(async (req) => {
    const c = await platformAdmin(req);
    const b = req.body || {};
    return svc.adminSetPlan(pool, keyParam(req), { status: b.status, planId: b.plan_id, interval: b.interval, periodEnd: b.period_end ?? null, trialEnd: b.trial_end ?? null, reason: b.reason, by: c.uid }, now());
  }));
  api.post("/admin/billing/accounts/:key/invoices", run(async (req) => {
    const c = await platformAdmin(req);
    return svc.createManualInvoice(pool, keyParam(req), { lines: req.body?.lines, description: req.body?.description, dueDays: req.body?.due_days, requestId: reqId(req) || null, by: c.uid }, now());
  }));
  api.post("/admin/billing/invoices/:id/pay", run(async (req) => {
    const c = await platformAdmin(req);
    const method = ["bank_transfer", "upi", "cheque", "cash", "other"].includes(req.body?.method) ? req.body.method : "bank_transfer";
    const r = await payInvoice(pool, String(req.params.id), { method, reference: req.body?.reference || "", by: c.uid, now: now() });
    if (r.invoice?.account_key) await syncBillingLock(pool, r.invoice.account_key, now());
    if (!r.already && r.account) {
      const { queueNotice } = await import("./notices.js");
      await queueNotice(pool, { id: `receipt:${r.invoice.id}`, kind: "receipt", acc: r.account, data: { invoice_id: r.invoice.id, number: r.invoice.number, tax_number: r.invoice.tax_number || "", amount_minor: r.invoice.total_minor, currency: r.invoice.currency }, brand, appUrl });
    }
    return { ok: true, already: Boolean(r.already), superseded: r.superseded || null, invoice: invoiceView(r.invoice), account: r.account ? await svc.summaryOf(pool, r.account, now()) : null };
  }));
  api.post("/admin/billing/invoices/:id/void", run(async (req) => {
    const c = await platformAdmin(req);
    return voidInvoice(pool, String(req.params.id), { reason: String(req.body?.reason || "voided").slice(0, 120), by: c.uid, now: now() });
  }));
  api.get("/admin/billing/invoices/:id/pdf", run(async (req) => {
    await platformAdmin(req);
    const inv = await getInvoice(pool, String(req.params.id));
    if (!inv) throw new HttpError(404, "not-found", "Invoice not found.");
    return pdfOf(inv);
  }));
  api.post("/admin/billing/agencies/:agencyId/suspend", run(async (req) => {
    const c = await platformAdmin(req);
    return svc.setPlatformSuspension(pool, String(req.params.agencyId), req.body?.suspended !== false, { by: c.uid, reason: req.body?.reason || null }, now());
  }));
  api.get("/admin/billing/config/:id", run(async (req) => {
    await platformAdmin(req);
    if (!CONFIG_IDS.has(req.params.id)) throw new HttpError(404, "not-found", "Unknown setting.");
    return { id: req.params.id, data: await getConfig(pool, req.params.id) };
  }));
  api.put("/admin/billing/config/:id", run(async (req) => {
    const c = await platformAdmin(req);
    const id = req.params.id;
    if (!CONFIG_IDS.has(id)) throw new HttpError(404, "not-found", "Unknown setting.");
    if (id === "tax_profile") return svc.saveTaxProfile(pool, req.body?.data || {}, { by: c.uid });
    if (id === "trial_policy") return svc.saveTrialPolicy(pool, req.body?.data || {}, { by: c.uid });
    const data = req.body?.data;
    if (!data || typeof data !== "object" || Array.isArray(data)) throw new HttpError(400, "invalid-argument", "data must be an object.");
    await setConfig(pool, id, data, c.uid);
    return { ok: true, id, data };
  }));
  api.get("/admin/billing/notices", run(async (req) => {
    await platformAdmin(req);
    const { rows } = await pool.query("SELECT id, account_key, agency_id, kind, to_email, subject, status, attempts, last_error, created_at, sent_at FROM billing_notices WHERE ($1::text IS NULL OR status = $1) ORDER BY created_at DESC LIMIT 200", [req.query?.status || null]);
    return { notices: rows };
  }));
  api.post("/admin/billing/sweep", run(async (req) => {
    await platformAdmin(req);
    return billingSweep(pool, { now: now(), purge: false, brand, appUrl });
  }));
}
