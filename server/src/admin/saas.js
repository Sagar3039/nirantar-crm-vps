/**
 * Agency reselling ("SaaS mode") on the VPS: the `saas` callable (port of functions/src/billing/api.js saas +
 * billing/service.js SaasPlan / SaasSubscription / createSaasClient). Tables: saas_plans, saas_subscriptions,
 * saas_signups (migration 999z1).
 *
 *   overview                 { plans, subscriptions, stats, entitlements, rebilling, sub_accounts, saas_settings }
 *   save_plan { plan, planId? } / delete_plan { planId }
 *   create_client { planId, interval, client: { name, email, first_name?, last_name?, phone? } | subAccountId, request_id? }
 *       The client sub-account is created on the VPS (accounts.createSubAccount: id made here, owner login +
 *       "set your password" e-mail, VPS-only), then put on the plan: billing account sub_<id> with plan_kind "saas"
 *       (trialing during the plan's trial, else active) and a SaasSubscription. No payment gateway is connected on
 *       the VPS yet (DECISIONS.md #10): the first payment / setup fee is collected by the agency as a manual invoice;
 *       the answer carries { payment: "manual", amount_cents }. One sign-up per request_id (retries return the first).
 *   subscription_action { subscriptionId, op: cancel | resume }
 *   settings { settings: { auto_pause?, allow_self_cancel? } }
 */
import { createHash } from "node:crypto";
import { withTx } from "../db/tx.js";
import * as tenancy from "../repo/tenancy.js";
import { newId } from "../lib/ids.js";
import { hit } from "../lib/rateLimit.js";
import { core } from "../billing/core.js";
import { agencyAccess } from "../billing/service.js";
import { ensureAccount, patchAccount, agencyKey, subKey, logEvent } from "../billing/accounts.js";
import { writeAudit, requestInfo } from "./audit.js";
import { emitPlatformEvent } from "../platformEvents/emit.js";
import { fail, activeCaller, requireAgencyOwner, isPlatformAdmin, actorOf, mutateSubAccount, EMAIL_RE, lowerTrim } from "./people.js";

const hashKey = (...parts) => createHash("sha256").update(parts.join("|")).digest("hex").slice(0, 32);
const iso = (t) => new Date(t).toISOString();
const ADDS = (t, interval) => {
  const d = new Date(t);
  if (interval === "yearly") d.setUTCFullYear(d.getUTCFullYear() + 1);
  else d.setUTCMonth(d.getUTCMonth() + 1);
  return d.getTime();
};

export function cleanSaasPlan(input = {}, agencyId) {
  const s = (v, n) => String(v ?? "").trim().slice(0, n);
  const name = s(input.name, 80);
  if (!name) throw fail("invalid-argument", "Plan name is required.");
  const money = (v, label) => {
    const n = Math.round(Number(v));
    if (!(n >= 0 && n <= 10000000)) throw fail("invalid-argument", `${label} is invalid.`);
    return n;
  };
  const monthly = money(input.price_monthly_cents, "Monthly price");
  const yearly = money(input.price_yearly_cents ?? monthly * (12 - (core.YEARLY_DISCOUNT_MONTHS || 2)), "Yearly price");
  const trial = Math.round(Number(input.trial_days || 0));
  if (!(trial >= 0 && trial <= 90)) throw fail("invalid-argument", "Trial days must be between 0 and 90.");
  const features = {};
  for (const f of core.SAAS_FEATURES || []) features[f] = input.features ? Boolean(input.features[f]) : true;
  const markup = Number(input.rebilling?.markup_percent ?? 0);
  if (!(markup >= 0 && markup <= 1000)) throw fail("invalid-argument", "Markup must be between 0% and 1000%.");
  return {
    agency_id: agencyId, name, description: s(input.description, 400), price_monthly_cents: monthly, price_yearly_cents: yearly, trial_days: trial,
    setup_fee_cents: money(input.setup_fee_cents ?? 0, "Setup fee"), features,
    limits: { contacts: Number(input.limits?.contacts ?? -1), users: Number(input.limits?.users ?? -1) },
    rebilling: { enabled: Boolean(input.rebilling?.enabled), markup_percent: markup }, is_active: input.is_active !== false,
  };
}

export function createSaas({ pool, accounts, now = () => Date.now() }) {
  const planRow = (r) => (r ? { id: r.id, ...r.doc } : null);
  const listPlans = async (agencyId) => (await pool.query("SELECT id, doc FROM saas_plans WHERE agency_id = $1 ORDER BY created_at LIMIT 200", [agencyId])).rows.map(planRow);
  const getPlan = async (id) => planRow((await pool.query("SELECT id, doc FROM saas_plans WHERE id = $1", [String(id || "")])).rows[0]);

  async function listSubscriptions(agencyId) {
    const { rows } = await pool.query(
      `SELECT s.id, s.doc, s.status, s.sub_account_id, sa.name, sa.email, b.status AS bill_status, b.doc AS bill, b.balance_micros
         FROM saas_subscriptions s LEFT JOIN sub_accounts sa ON sa.id = s.sub_account_id LEFT JOIN billing_accounts b ON b.id = 'sub_' || s.sub_account_id
        WHERE s.agency_id = $1 ORDER BY s.created_at DESC LIMIT 1000`, [agencyId]);
    return rows.map((r) => ({
      ...r.doc, id: r.id, status: r.bill_status || r.status, sub_account_name: r.name ?? "(deleted)", sub_account_email: r.email || "",
      cancel_at_period_end: Boolean(r.bill?.cancel_at_period_end), current_period_end: r.bill?.current_period_end ? iso(Number(r.bill.current_period_end) || Date.parse(r.bill.current_period_end)) : null,
      wallet_micros: Number(r.balance_micros) || 0, card: null,
    }));
  }

  function stats(subs) {
    const live = subs.filter((s) => ["active", "past_due"].includes(s.status));
    const mrr = live.reduce((t, s) => t + (s.interval === "yearly" ? Math.round((s.price_cents || 0) / 12) : s.price_cents || 0), 0);
    return {
      mrr_cents: mrr, arr_cents: mrr * 12, active: live.length, trialing: subs.filter((s) => s.status === "trialing").length,
      churned: subs.filter((s) => ["canceled", "unpaid"].includes(s.status)).length, past_due: subs.filter((s) => s.status === "past_due").length,
      revenue_cents: 0, rebilling_earnings_micros: 0,
    };
  }

  async function assertSaasMode(agencyId) {
    const access = await agencyAccess(pool, agencyId);
    if (!access?.features?.saas_mode) throw fail("failed-precondition", "SaaS mode is not part of your current plan. Every current package includes it: change plan in Settings → Billing.");
    return access;
  }

  async function createClient(req, caller, agencyId, data) {
    await assertSaasMode(agencyId);
    const plan = await getPlan(data.planId);
    if (!plan || plan.agency_id !== agencyId || !plan.is_active) throw fail("invalid-argument", "That SaaS plan is not available.");
    const interval = data.interval || "monthly";
    if (!["monthly", "yearly"].includes(interval)) throw fail("invalid-argument", "Interval must be monthly or yearly.");
    const subAccountId = data.subAccountId ? String(data.subAccountId) : null;
    const client = data.client || {};
    const email = lowerTrim(client.email);
    if (!subAccountId) {
      if (!String(client.name || "").trim()) throw fail("invalid-argument", "Business name is required.");
      if (!EMAIL_RE.test(email)) throw fail("invalid-argument", "A valid client email is required.");
    } else {
      const s = await tenancy.getSubAccountDoc(pool, subAccountId);
      if (!s || s.agency_id !== agencyId) throw fail("invalid-argument", "Sub-account not found.");
    }
    const rid = String(data.request_id || "").trim().slice(0, 100) || `auto:${subAccountId || email}:${plan.id}:${interval}`;
    const signupId = `ss_${hashKey("saas_signup", agencyId, rid)}`;
    const prior = (await pool.query("SELECT doc FROM saas_signups WHERE id = $1", [signupId])).rows[0]?.doc;
    if (prior?.status === "completed") {
      if (prior.plan_id !== plan.id || prior.interval !== interval) throw fail("already-exists", "This request was already used for a different client or plan. Close the form and start again.");
      return { ok: true, duplicate: true, sub_account_id: prior.sub_account_id, subscription_id: prior.subscription_id, invoice: null };
    }
    const trial = Number(plan.trial_days) > 0;
    const price = interval === "yearly" ? plan.price_yearly_cents : plan.price_monthly_cents;
    let accountId = subAccountId;
    if (!accountId) {
      const created = await accounts.createSubAccount(req, {
        agencyId,
        account: { name: String(client.name).trim(), email, owner_email: email, first_name: String(client.first_name || "").trim(), last_name: String(client.last_name || "").trim(), phone: String(client.phone || "").trim(), plan: "pro" },
      });
      accountId = created.id;
    }
    const t = now();
    const subscriptionId = `saas_${signupId}`;
    await withTx(pool, actorOf(caller), async (db) => {
      await mutateSubAccount(db, accountId, (s) => (s ? { ...s, saas_plan_id: plan.id, created_via: subAccountId ? s.created_via || null : "saas", plan_kind: "saas", status: trial ? "trial" : "active" } : null));
      await ensureAccount(db, subKey(accountId), t);
      const start = trial ? { status: "trialing", trial_end: t + plan.trial_days * core.DAY, current_period_start: t, current_period_end: t + plan.trial_days * core.DAY }
        : { status: "active", trial_end: null, current_period_start: t, current_period_end: ADDS(t, interval) };
      const acc = await patchAccount(db, subKey(accountId), {
        plan_kind: "saas", plan_id: plan.id, plan_name: plan.name, saas_plan_id: plan.id, saas_features: plan.features || {}, price_cents: price, price_minor: price, plan_version: plan.version || 1,
        interval, cancel_at_period_end: false, canceled_at: null, ...start,
      }, t);
      const saasSub = { agency_id: agencyId, sub_account_id: accountId, saas_plan_id: plan.id, plan_name: plan.name, interval, price_cents: price, signup_id: signupId, created_at: iso(t) };
      await db.query(
        `INSERT INTO saas_subscriptions (id, agency_id, sub_account_id, saas_plan_id, status, doc) VALUES ($1, $2, $3, $4, $5, $6)
         ON CONFLICT (id) DO UPDATE SET status = EXCLUDED.status, doc = EXCLUDED.doc, updated_at = now()`,
        [subscriptionId, agencyId, accountId, plan.id, start.status, saasSub]);
      await db.query(
        `INSERT INTO saas_signups (id, agency_id, doc) VALUES ($1, $2, $3) ON CONFLICT (id) DO UPDATE SET doc = EXCLUDED.doc, updated_at = now()`,
        [signupId, agencyId, { agency_id: agencyId, request_id: rid, sub_account_id: accountId, existing: Boolean(subAccountId), plan_id: plan.id, interval, status: "completed", subscription_id: subscriptionId, created_by: caller.uid, completed_at: iso(t) }]);
      await logEvent(db, "customer.subscription.created", acc, { saas_plan: plan.id, interval, trial });
      if (trial) {
        await emitPlatformEvent(db, "trial.started", { scope: "sub_account", plan: { name: plan.name }, trial: { days_left: Number(plan.trial_days), end_date: new Date(t + plan.trial_days * core.DAY).toISOString().slice(0, 10) } },
          { agencyId, subAccountId: accountId, dedupeKey: `trial.started:${subscriptionId}` });
      }
      await writeAudit(db, { agencyId, subAccountId: accountId, actor: caller, action: "saas.client_created", targetType: "sub_account", targetId: accountId,
        summary: `Put ${subAccountId ? "a sub-account" : `new client "${client.name}"`} on the SaaS plan "${plan.name}"`, metadata: { plan_id: plan.id, interval, trial }, request: requestInfo(req) });
    });
    const due = (trial ? 0 : price) + (Number(plan.setup_fee_cents) || 0);
    return { ok: true, sub_account_id: accountId, subscription_id: subscriptionId, invoice: null, ...(due > 0 ? { payment: "manual", amount_cents: due } : {}) };
  }

  async function saas(req, data = {}) {
    const caller = await activeCaller(pool, req);
    const agencyId = isPlatformAdmin(caller.profile) ? String(data.agencyId || caller.profile.agency_id || "") : caller.profile.agency_id;
    if (!agencyId) throw fail("failed-precondition", "No agency selected.");
    await requireAgencyOwner(pool, req, agencyId, caller);
    const r = await hit(pool, "saas", agencyId, 60, { now: now() });
    if (!r.ok) throw fail("resource-exhausted", "Too many requests. Please wait a minute and try again.");
    switch (data.action) {
      case "overview": {
        const [plans, subscriptions, agency, subs] = await Promise.all([
          listPlans(agencyId), listSubscriptions(agencyId), ensureAccount(pool, agencyKey(agencyId), now()),
          pool.query("SELECT id, name, email FROM sub_accounts WHERE agency_id = $1 ORDER BY name LIMIT 300", [agencyId]),
        ]);
        const access = await agencyAccess(pool, agencyId, agency, now());
        return { plans, subscriptions, stats: stats(subscriptions), stripe_connect: null, entitlements: access, rebilling: agency.rebilling || { enabled: false, markup_percent: 0 },
          sub_accounts: subs.rows.map((s) => ({ id: s.id, name: s.name, email: s.email || "" })), saas_settings: { ...core.DEFAULT_SAAS_SETTINGS, ...(agency.saas_settings || {}) } };
      }
      case "save_plan": {
        await assertSaasMode(agencyId);
        const clean = cleanSaasPlan(data.plan || {}, agencyId);
        if (data.planId) {
          const old = await getPlan(data.planId);
          if (!old || old.agency_id !== agencyId) throw fail("invalid-argument", "Plan not found.");
          const repriced = ["price_monthly_cents", "price_yearly_cents", "setup_fee_cents"].some((f) => (old[f] ?? null) !== clean[f]);
          const { id: _id, ...rest } = old;
          const doc = { ...rest, ...clean, version: (Number(old.version) || 1) + (repriced ? 1 : 0), updated_at: iso(now()) };
          await pool.query("UPDATE saas_plans SET doc = $2, updated_at = now() WHERE id = $1", [old.id, doc]);
          return { id: old.id, ...doc };
        }
        const id = newId();
        const doc = { ...clean, version: 1, created_at: iso(now()) };
        await pool.query("INSERT INTO saas_plans (id, agency_id, doc) VALUES ($1, $2, $3)", [id, agencyId, doc]);
        return { id, ...doc };
      }
      case "delete_plan": {
        const plan = await getPlan(data.planId);
        if (!plan || plan.agency_id !== agencyId) throw fail("invalid-argument", "Plan not found.");
        if ((await pool.query("SELECT 1 FROM saas_subscriptions WHERE saas_plan_id = $1 LIMIT 1", [plan.id])).rows.length) throw fail("failed-precondition", "This plan has subscribers. Deactivate it instead of deleting it.");
        await pool.query("DELETE FROM saas_plans WHERE id = $1", [plan.id]);
        return { ok: true };
      }
      case "create_client": return createClient(req, caller, agencyId, data);
      case "subscription_action": {
        const { rows } = await pool.query("SELECT * FROM saas_subscriptions WHERE id = $1", [String(data.subscriptionId || "")]);
        const sub = rows[0];
        if (!sub || sub.agency_id !== agencyId) throw fail("invalid-argument", "Subscription not found.");
        const op = String(data.op || "");
        if (!["cancel", "resume"].includes(op)) throw fail("invalid-argument", "Unknown subscription action.");
        const acc = await withTx(pool, actorOf(caller), async (db) => {
          const a = await patchAccount(db, subKey(sub.sub_account_id), op === "cancel" ? { cancel_at_period_end: true } : { cancel_at_period_end: false }, now());
          await db.query("UPDATE saas_subscriptions SET status = $2, updated_at = now() WHERE id = $1", [sub.id, a.status || sub.status]);
          return a;
        });
        return { ok: true, status: acc.status, cancel_at_period_end: Boolean(acc.cancel_at_period_end) };
      }
      case "settings": {
        const input = data.settings || {};
        const next = {};
        if (input.auto_pause !== undefined) next.auto_pause = Boolean(input.auto_pause);
        if (input.allow_self_cancel !== undefined) next.allow_self_cancel = Boolean(input.allow_self_cancel);
        const acc = await withTx(pool, actorOf(caller), (db) => patchAccount(db, agencyKey(agencyId), (cur) => ({ saas_settings: { ...core.DEFAULT_SAAS_SETTINGS, ...(cur.saas_settings || {}), ...next } }), now()));
        return { ok: true, saas_settings: acc.saas_settings };
      }
      default: throw fail("invalid-argument", "Unknown SaaS action.");
    }
  }

  return { saas, cleanSaasPlan };
}
