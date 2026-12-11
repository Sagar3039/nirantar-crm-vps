/**
 * Platform billing operations (what functions/src/billing/service.js does for the `billing` / `access` callables),
 * PostgreSQL edition without a payment gateway: plans are bought through invoices that the platform admin marks paid
 * (bank transfer, UPI, cheque), wallets are topped up by the platform admin, everything else (entitlements, trial,
 * dunning, locks, usage, rebilling, GST invoices) follows the Firebase rules.
 */
import { withTx } from "../db/tx.js";
import { core, gst, bad, precondition, curOf, isoOrNull, fmtMoney, MICROS_PER_MINOR, whoPaysRules } from "./core.js";
import { ensureAccount, getAccount, saveAccount, patchAccount, logEvent, priceBook, getConfig, setConfig, trialDays, agencyKey, subKey } from "./accounts.js";
import { createInvoice, payInvoice, listInvoices, invoiceIdFor, invoiceView, LOCK_CLEAR } from "./invoices.js";
import { payerFor, trialEmailsPerDay, usagePolicy } from "./metering.js";
import { syncBillingLock } from "./locks.js";
import { emitPlatformEvent } from "../platformEvents/emit.js";

const ACTOR = { type: "system", id: "billing" };

/**
 * Why a module is off for this sub-account, in words the person seeing it can act on (no "Upgrade in Settings ->
 * Billing": agencies cannot change their platform plan there, and sub-account users never could).
 *   access  getAccess() result;  module  core.MODULES id (or a plan feature id with { feature: true });  label  "AI"...
 */
export function moduleGateMessage(access, module, label, { feature = false } = {}) {
  const what = label || module;
  if (access?.source === "saas") {
    const plan = access.saas_plan_name ? `the "${access.saas_plan_name}" plan` : "the plan";
    return `${what} is switched off in ${plan} your agency set up for this sub-account. Ask your agency to switch ${what} on for that plan.`;
  }
  const has = (p) => (feature ? Boolean(p.features?.[module]) : (p.modules || []).includes(module));
  const plans = core.PLANS_ON_SALE.filter(has).map((p) => p.name);
  const unlocks = (a) => (feature ? core.ADDON_UNLOCKS[a.id]?.features : core.ADDON_UNLOCKS[a.id]?.modules) || [];
  const addons = core.ADDONS.filter((a) => unlocks(a).includes(module)).map((a) => `the ${a.name} add-on`);
  const ways = [...(plans.length ? [`the ${plans.join(" or ")} plan`] : []), ...addons];
  const current = access?.plan_name ? `your agency's ${access.plan_name} plan` : "your agency's current plan";
  return `${what} is not part of ${current}.${ways.length ? ` It comes with ${ways.join(" or ")}.` : ""} Your agency owner can contact support to have it added.`;
}

export function walletView(acc) {
  const w = acc?.wallet || {};
  return {
    balance_micros: w.balance_micros || 0, balance_cents: Math.round((w.balance_micros || 0) / MICROS_PER_MINOR),
    auto_recharge: w.auto_recharge || { enabled: false, threshold_cents: 1000, amount_cents: 2500 }, block_on_empty: w.block_on_empty !== false,
  };
}

const PROVIDER_INFO = (currency) => ({ name: "manual", keyId: null, currency: String(currency || "usd").toUpperCase(), live: false, mode: "manual", configured: true, hosted_checkout: false, warning: "Online payments are not connected yet: invoices are paid by bank transfer and recorded by the platform." });

/** Firebase summarize(): the account as the Billing screens read it. */
export async function summaryOf(db, acc, now = Date.now()) {
  const book = await priceBook(db, curOf(acc)).catch(() => null);
  const amountOrNull = (fn) => { if (!book) return null; try { return fn(book); } catch { return null; } };
  const plan = acc.plan_kind === "saas" ? null : core.getPlan(acc.plan_id);
  const base = (b) => (acc.plan_kind === "saas" ? Number(acc.price_minor ?? acc.price_cents) || 0 : acc.price_snapshot?.amount_minor ?? (plan ? b.plan(plan.id, acc.interval) : 0));
  const addons = (b) => Object.keys(acc.addons || {}).reduce((s, id) => s + (core.getAddon(id) ? acc.addons[id]?.price_minor ?? b.addon(id) ?? 0 : 0), 0) * core.intervalMonths(acc.interval);
  return {
    key: acc.id, scope: acc.scope, agency_id: acc.agency_id, customer_id: acc.customer_id || null,
    status: acc.status, plan_kind: acc.plan_kind, plan_id: acc.plan_id, plan_name: plan?.name || acc.plan_name || null,
    interval: acc.interval, currency: curOf(acc).toUpperCase(),
    price_cents: amountOrNull(base), addons_cents: amountOrNull(addons),
    price_snapshot: acc.price_snapshot || null, platform_suspended: Boolean(acc.platform_suspended), founding_member: Boolean(acc.founding_member),
    trial_end: isoOrNull(acc.trial_end), trial_restartable: trialRestartable(acc, now), current_period_start: isoOrNull(acc.current_period_start), current_period_end: isoOrNull(acc.current_period_end),
    cancel_at_period_end: Boolean(acc.cancel_at_period_end), addons: Object.keys(acc.addons || {}), credit_cents: acc.credit_cents || 0,
    default_payment_method_id: acc.default_payment_method_id || null, attempt_count: acc.attempt_count || 0,
    next_retry_at: isoOrNull(acc.next_retry_at), last_failure: acc.last_failure || null, billing_details: acc.billing_details || {},
    wallet: walletView(acc), trial_emails_per_day: acc.scope === "agency" && acc.status === "trialing" ? trialEmailsPerDay() : 0, rebilling: acc.rebilling || { enabled: false, markup_percent: 0 }, earnings_micros: acc.earnings_micros || 0,
    stripe_connect: { connected: false }, entitlements: core.entitlementsFor(acc, now), past_due_since: isoOrNull(acc.past_due_since),
    pause: acc.pause ? { active: Boolean(acc.pause.active), since: isoOrNull(acc.pause.since), resume_plan_id: acc.pause.resume_plan_id || null } : null,
    pause_price_cents: amountOrNull((b) => b.pause()), open_invoice_id: acc.open_invoice_id || null,
    saas_settings: acc.scope === "agency" ? { ...core.DEFAULT_SAAS_SETTINGS, ...(acc.saas_settings || {}) } : undefined,
    provider: PROVIDER_INFO(curOf(acc)), created_at: acc.created_at,
  };
}

/** Agency access with the platform suspension (Agency.status "suspended"). */
export async function agencyAccess(db, agencyId, account = null, now = Date.now()) {
  const acc = account || (await ensureAccount(db, agencyKey(agencyId), now));
  const { rows } = await db.query("SELECT status FROM agencies WHERE id = $1", [agencyId]);
  return core.accessFor(acc, now, { platformSuspended: rows[0]?.status === "suspended" });
}

/** The `access` callable's billing part (getAccess). */
export async function getAccess(db, { agencyId, accountId = null, now = Date.now() }) {
  const agency = await ensureAccount(db, agencyKey(agencyId), now);
  const agencyAcc = await agencyAccess(db, agencyId, agency, now);
  let result = agencyAcc;
  if (accountId) {
    const sub = await getAccount(db, subKey(accountId));
    result = core.subAccountAccess(agencyAcc, sub, sub?.plan_kind === "saas" ? { features: sub.saas_features || {}, name: sub.plan_name } : null, agency.saas_settings || core.DEFAULT_SAAS_SETTINGS);
    result.agency_rebilling = Boolean((await payerFor(db, accountId, now).catch(() => null))?.rebill ?? agency.rebilling?.enabled);
    const { rows } = await db.query("SELECT lifecycle_status FROM sub_accounts WHERE id = $1", [accountId]);
    const life = rows[0]?.lifecycle_status || "active";
    result.account_lifecycle = life;
    if (life === "paused" || life === "pending_deletion") result.account_paused = true;
  }
  if (result.state !== "ok" || result.account_paused) {
    const { rows } = await db.query("SELECT name, owner_email, phone FROM agencies WHERE id = $1", [agencyId]);
    result.agency_contact = rows[0] ? { name: rows[0].name || "", email: rows[0].owner_email || "", phone: rows[0].phone || "" } : null;
  }
  return result;
}

export async function catalog(db, now = Date.now()) {
  const policy = await usagePolicy(db);
  return {
    currency: "USD", usage_billing: whoPaysRules.describePolicy(Object.keys(core.RATE_CARD), policy),
    plans: core.PLANS_ON_SALE, trial_offer: core.trialOfferAt(now), addons: core.ADDONS, rate_card: core.RATE_CARD, test_cards: [], saas_features: core.SAAS_FEATURES,
    trial_days: await trialDays(db), yearly_discount_months: core.YEARLY_DISCOUNT_MONTHS, payment_mode: "manual",
    provider: PROVIDER_INFO("usd"), prices: (await getConfig(db, "prices")) || {},
  };
}

/** Manual mode: the trial starts without a card (the first invoice is issued at trial end, paid by bank transfer). */
export async function startTrial(pool, key, { planId = core.DEFAULT_TRIAL_PLAN, interval = "monthly", now = Date.now() } = {}) {
  const plan = core.getPlan(planId);
  if (!plan) throw bad("Unknown plan.");
  if (plan.legacy) throw precondition("This plan is no longer available. Choose one of the current plans.");
  if (!core.INTERVALS.includes(interval)) throw bad("Interval must be monthly, quarterly or yearly.");
  const offer = core.trialOfferAt(now);
  const days = offer?.plan_id === plan.id ? offer.trial_days : await trialDays(pool);
  await ensureAccount(pool, key, now);
  const next = await withTx(pool, ACTOR, async (tx) => {
    const acc = await getAccount(tx, key, { forUpdate: true });
    if (acc.scope !== "agency") throw precondition("Only agencies start a platform trial.");
    if (acc.platform_suspended) throw precondition("This account is suspended. Contact support.");
    if (acc.status !== "incomplete") throw precondition("Your free trial has already been used. Choose a plan to continue.");
    const book = await priceBook(tx, curOf(acc));
    let snap = null;
    try { snap = { plan_id: plan.id, interval, currency: curOf(acc), amount_minor: book.plan(plan.id, interval), plan_version: book.version(plan.id), at: new Date(now).toISOString() }; } catch { snap = null; }
    const saved = await saveAccount(tx, {
      ...acc, status: "trialing", plan_id: plan.id, interval, trial_end: now + days * core.DAY, current_period_start: now, current_period_end: now + days * core.DAY,
      trial_started_at: new Date(now).toISOString(), ...(offer?.plan_id === plan.id ? { trial_offer: offer.id } : {}), ...(snap ? { price_snapshot: snap, price_minor: snap.amount_minor, plan_version: snap.plan_version } : {}),
    }, now);
    await logEvent(tx, "customer.subscription.created", saved, { plan: plan.id, interval, trial: true });
    await emitPlatformEvent(tx, "trial.started", { scope: "agency", plan: { name: plan.name || plan.id }, trial: { days_left: days, end_date: new Date(now + days * core.DAY).toISOString().slice(0, 10) } },
      { agencyId: acc.owner_id || acc.agency_id || null, dedupeKey: `trial.started:${key}:${now}` });
    return saved;
  });
  await syncBillingLock(pool, key, now);
  return { ok: true, account: await summaryOf(pool, next, now) };
}

/**
 * Try another plan during the free trial (Settings > Billing): nothing to pay. The trial lasts as long as that plan's
 * trial would have, counted from the day this one started, so switching never makes a trial longer than choosing the
 * plan at sign-up. `preview` only says what it would do: { plan_id, trial_end, price_minor, blocked_reason }.
 */
export async function switchTrial(pool, key, { planId, interval = "monthly", preview = false, now = Date.now() } = {}) {
  const plan = core.getPlan(planId);
  if (!plan || plan.legacy) throw bad("Unknown plan.");
  if (!core.INTERVALS.includes(interval)) throw bad("Interval must be monthly, quarterly or yearly.");
  const normalDays = await trialDays(pool);
  await ensureAccount(pool, key, now);
  const work = async (tx) => {
    const acc = await getAccount(tx, key, { forUpdate: !preview });
    if (acc.scope !== "agency" || acc.status !== "trialing") throw precondition("You can only switch plans this way during a free trial.");
    if (acc.platform_suspended) throw precondition("This account is suspended. Contact support.");
    const started = Date.parse(acc.trial_started_at || "") || acc.current_period_start || now;
    const offer = core.trialOfferAt(started);
    const onOffer = offer?.plan_id === plan.id;
    const trialEnd = started + (onOffer ? offer.trial_days : normalDays) * core.DAY;
    const q = await planQuote(tx, acc, plan, interval, now);
    let blocked = null;
    if (acc.plan_id === plan.id) blocked = "You are already on this plan.";
    else if (trialEnd <= now) blocked = `The free trial of the ${plan.name} plan has ended. Subscribe to use it.`;
    else try { q.check(); } catch (e) { blocked = e.message; }
    if (preview) return { plan_id: plan.id, interval, trial_end: isoOrNull(trialEnd), price_minor: q.price, currency: curOf(acc).toUpperCase(), blocked_reason: blocked };
    if (blocked) throw precondition(blocked);
    const snap = { plan_id: plan.id, interval, currency: curOf(acc), amount_minor: q.price, plan_version: q.book.version(plan.id), at: new Date(now).toISOString() };
    const saved = await saveAccount(tx, {
      ...acc, plan_id: plan.id, interval, trial_end: trialEnd, current_period_end: trialEnd, trial_started_at: new Date(started).toISOString(),
      trial_offer: onOffer ? offer.id : null, price_snapshot: snap, price_minor: snap.amount_minor, plan_version: snap.plan_version,
    }, now);
    await logEvent(tx, "customer.subscription.updated", saved, { plan: plan.id, interval, from: acc.plan_id, trial: true });
    return saved;
  };
  if (preview) return work(pool);
  const next = await withTx(pool, ACTOR, work);
  await syncBillingLock(pool, key, now);
  return { ok: true, account: await summaryOf(pool, next, now) };
}

/**
 * What choosing `plan` on `interval` costs now, for both the preview and the invoice.
 * A change while active charges the prorated difference (same cycle), or a whole new cycle less the unused time of
 * the current one (longer cycle). A shorter cycle waits for the end of what is already paid: `blocked`.
 */
async function planQuote(db, acc, plan, interval, now) {
  const book = await priceBook(db, curOf(acc));
  const changing = acc.status === "active" && acc.current_period_end > now;
  if (plan.legacy && acc.plan_id !== plan.id) throw precondition("This plan is no longer available. Choose one of the current plans.");
  const price = book.plan(plan.id, interval);
  let blocked = null;
  let used = 0;
  if (changing && acc.plan_id === plan.id && acc.interval === interval) blocked = "already";
  else if (changing && core.intervalMonths(interval) < core.intervalMonths(acc.interval)) {
    blocked = "paid";
  }
  // Downgrades are refused until the agency fits the smaller plan's sub-account limit.
  const limit = plan.limits.sub_accounts;
  if (!blocked && limit >= 0) {
    const { rows } = await db.query("SELECT count(*)::int AS n FROM sub_accounts WHERE agency_id = $1 AND coalesce(lifecycle_status, 'active') <> 'pending_deletion'", [acc.agency_id]);
    if (rows[0].n > limit) { blocked = "limit"; used = rows[0].n; }
  }
  const check = () => {
    const date = new Date(acc.current_period_end || 0).toISOString().slice(0, 10);
    const n = used;
    const name = plan.name;
    if (blocked === "already") throw precondition("You are already on this plan.");
    if (blocked === "paid") throw precondition(`You have already paid until ${date}. You can choose a shorter billing cycle after that date.`);
    if (blocked === "limit") throw precondition(`The ${name} plan allows ${limit} sub-accounts; you have ${n}. Remove some first.`);
  };
  const sameCycle = changing && acc.interval === interval;
  const lines = [];
  if (changing) {
    const oldPrice = acc.price_snapshot?.amount_minor ?? book.plan(acc.plan_id, acc.interval);
    const p = core.prorate({ oldPrice, newPrice: price, periodStart: acc.current_period_start, periodEnd: acc.current_period_end, now });
    lines.push({ description: `Unused time on ${core.getPlan(acc.plan_id)?.name || "current plan"}`, amount_cents: -p.credit });
    if (sameCycle) lines.push({ description: `Remaining time on ${plan.name}`, amount_cents: p.charge });
  }
  if (!sameCycle) lines.push({ description: `${plan.name} (${interval})`, amount_cents: price });
  return { book, changing, sameCycle, price, lines, check, period_end: sameCycle ? acc.current_period_end : core.addPeriod(now, interval) };
}

/** The confirm window of Settings > Billing: what the change costs today (before tax), and why it can't be done. */
export async function previewPlanChange(pool, key, { planId, interval = "monthly", now = Date.now() } = {}) {
  const plan = core.getPlan(planId);
  if (!plan) throw bad("Unknown plan.");
  if (!core.INTERVALS.includes(interval)) throw bad("Interval must be monthly, quarterly or yearly.");
  const acc = await ensureAccount(pool, key, now);
  const q = await planQuote(pool, acc, plan, interval, now);
  let blocked = null;
  try { q.check(); } catch (e) { blocked = e.message; }
  return {
    plan_id: plan.id, interval, amount_cents: q.price, payment_mode: "manual", mode: q.changing ? "change" : "start", lines: q.lines,
    net_cents: q.lines.reduce((s, l) => s + l.amount_cents, 0), credit_cents: acc.credit_cents || 0, tax_minor: 0,
    period_end: isoOrNull(q.period_end), blocked_reason: blocked,
  };
}

/**
 * Subscribe / change plan. Manual mode: an invoice for the plan (planQuote) is issued; paying it (payInvoice) applies
 * the plan. -> { ok:false, status:"payment_due", invoice }
 */
export async function subscribe(pool, key, { planId, interval = "monthly", by = null, now = Date.now() } = {}) {
  const plan = core.getPlan(planId);
  if (!plan) throw bad("Unknown plan.");
  if (!core.INTERVALS.includes(interval)) throw bad("Interval must be monthly, quarterly or yearly.");
  await ensureAccount(pool, key, now);
  const out = await withTx(pool, ACTOR, async (tx) => {
    const acc = await getAccount(tx, key, { forUpdate: true });
    if (acc.scope !== "agency") throw precondition("Only agencies can subscribe to a platform plan.");
    if (acc.platform_suspended || acc.status === "suspended") throw precondition("This account is suspended. Contact support.");
    const q = await planQuote(tx, acc, plan, interval, now);
    q.check();
    const { changing, lines, price } = q;
    const snap = { plan_id: plan.id, interval, currency: curOf(acc), amount_minor: price, plan_version: q.book.version(plan.id), at: new Date(now).toISOString() };
    const patch = {
      plan_id: plan.id, interval, status: "active", price_snapshot: snap, price_minor: price, plan_version: snap.plan_version,
      ...(q.sameCycle ? {} : { current_period_start: now, current_period_end: q.period_end }),
    };
    const { invoice } = await createInvoice(tx, acc, {
      id: invoiceIdFor("sub", key, planId, interval, acc.status, acc.plan_id, acc.interval, acc.current_period_start, acc.current_period_end),
      type: changing ? "proration" : "subscription", description: changing ? `Plan change to ${plan.name}` : `${plan.name} subscription`, lines,
      on_paid: { kind: "plan", clear_lock: true, patch, event: changing ? "customer.subscription.updated" : "customer.subscription.created", event_data: { plan: plan.id, interval },
        ...(changing ? { expect: { status: acc.status, plan_id: acc.plan_id, interval: acc.interval, current_period_end: acc.current_period_end ?? null } } : {}) },
      due_at: now + 7 * core.DAY, by,
    }, now);
    return { invoice, acc };
  });
  if (out.invoice.status === "paid") {
    // Fully covered by account credit (or a net credit): apply at once.
    await payInvoice(pool, out.invoice.id, { method: "credit", now }).catch(() => null);
    return { ok: true, invoice: invoiceView(out.invoice), account: await summaryOf(pool, await getAccount(pool, key), now) };
  }
  return { ok: false, status: "payment_due", invoice: invoiceView(out.invoice), account: await summaryOf(pool, out.acc, now), message: `Invoice ${out.invoice.number} for ${fmtMoney(out.invoice.total_minor, out.invoice.currency)} was issued. The plan starts when it is paid.` };
}

export async function cancelSubscription(pool, key, { immediately = false, reason = "user_canceled", now = Date.now() } = {}) {
  const next = await withTx(pool, ACTOR, async (tx) => {
    const acc = await getAccount(tx, key, { forUpdate: true });
    if (!acc) throw precondition("No billing account.");
    if (["canceled", "trial_expired", "unpaid", "expired"].includes(acc.status)) throw precondition("This subscription has already ended.");
    const patch = immediately || acc.status !== "active"
      ? { status: "canceled", canceled_at: now, terminated_at: now, cancel_at_period_end: false, cancel_reason: reason, canceled_from: acc.status }
      : { cancel_at_period_end: true, cancel_requested_at: now, cancel_reason: reason };
    const saved = await saveAccount(tx, { ...acc, ...patch }, now);
    await logEvent(tx, patch.status === "canceled" ? "customer.subscription.deleted" : "customer.subscription.updated", saved, { reason, immediately: Boolean(immediately) });
    return saved;
  });
  await syncBillingLock(pool, key, now);
  return { ok: true, account: await summaryOf(pool, next, now) };
}

const trialRestartable = (acc, now) => acc.scope === "agency" && acc.status === "canceled" && acc.canceled_from === "trialing"
  && acc.cancel_reason === "user_canceled" && Number(acc.trial_end) > now && !acc.platform_suspended;

export async function resumeSubscription(pool, key, { now = Date.now() } = {}) {
  const acc = await getAccount(pool, key);
  if (!acc) throw precondition("No billing account.");
  if (acc.status === "active" && acc.cancel_at_period_end) {
    const next = await withTx(pool, ACTOR, (tx) => patchAccount(tx, key, { cancel_at_period_end: false, cancel_requested_at: null }, now));
    await logEvent(pool, "customer.subscription.updated", next, { resumed: true });
    return { ok: true, account: await summaryOf(pool, next, now) };
  }
  // A free trial its owner cancelled early can be taken up again until the day it would have ended.
  if (trialRestartable(acc, now)) {
    const next = await withTx(pool, ACTOR, (tx) => patchAccount(tx, key, (cur) => {
      if (!trialRestartable(cur, now)) throw precondition("Nothing to resume.");
      return { status: "trialing", canceled_at: null, terminated_at: null, cancel_reason: null, canceled_from: null };
    }, now));
    await logEvent(pool, "customer.subscription.updated", next, { resumed: true, trial: true });
    await syncBillingLock(pool, key, now);
    return { ok: true, account: await summaryOf(pool, next, now) };
  }
  // A locked account reactivates by choosing a plan (an invoice to pay).
  if (core.BLOCKED_STATUSES.includes(acc.status) && acc.status !== "suspended") return subscribe(pool, key, { planId: acc.plan_id || core.DEFAULT_TRIAL_PLAN, interval: acc.interval || "monthly", now });
  throw precondition("Nothing to resume.");
}

export async function setRebilling(pool, key, { enabled, markup_percent: markup = 0 } = {}, now = Date.now()) {
  const acc = await ensureAccount(pool, key, now);
  const access = await agencyAccess(pool, acc.agency_id, acc, now);
  const m = Math.round(Number(markup) || 0);
  if (enabled && !access.features.rebilling) throw precondition("Rebilling is not part of your plan. Choose the Team plan or a bigger one to use it.");
  if (m > 0 && !access.features.rebilling_markup) throw precondition("A markup needs the Agency or Enterprise plan. Your plan rebills at cost.");
  if (!(m >= 0 && m <= 1000)) throw bad("Markup must be 0 to 1000%.");
  const next = await withTx(pool, ACTOR, (tx) => patchAccount(tx, key, { rebilling: { enabled: Boolean(enabled), markup_percent: enabled ? m : 0 } }, now));
  await logEvent(pool, "rebilling.updated", next, { enabled: Boolean(enabled), markup_percent: m });
  return { ok: true, rebilling: next.rebilling };
}

/** Auto-recharge settings are stored (validated like Firebase) but never charge: there is no saved payment method. */
export async function setAutoRecharge(pool, key, { enabled, threshold_cents, amount_cents } = {}, now = Date.now()) {
  const acc = await ensureAccount(pool, key, now);
  const t = Math.round(Number(threshold_cents));
  const a = Math.round(Number(amount_cents));
  if (enabled) throw precondition("Auto-recharge needs online payments, which are not connected yet. Ask the platform to top up your wallet.");
  const next = await withTx(pool, ACTOR, (tx) => patchAccount(tx, key, (c) => ({ wallet: { ...(c.wallet || {}), auto_recharge: { enabled: false, threshold_cents: Number.isFinite(t) ? t : 1000, amount_cents: Number.isFinite(a) ? a : 2500 } } }), now));
  return { ok: true, wallet: walletView(next ?? acc) };
}

export async function setWalletOptions(pool, key, { block_on_empty } = {}, now = Date.now()) {
  await ensureAccount(pool, key, now);
  const next = await withTx(pool, ACTOR, (tx) => patchAccount(tx, key, (c) => (typeof block_on_empty === "boolean" ? { wallet: { ...(c.wallet || {}), block_on_empty } } : {}), now));
  return { ok: true, wallet: walletView(next) };
}

/** Billing details (name, e-mail, address, GSTIN / state for GST invoices). */
export async function updateBillingDetails(pool, key, details = {}, now = Date.now()) {
  const s = (v, n = 200) => String(v ?? "").trim().slice(0, n);
  const email = s(details.email).toLowerCase();
  if (email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) throw bad("Enter a valid billing email.");
  const gstin = s(details.gstin, 15).toUpperCase();
  if (gstin) {
    const v = gst.validateGstin(gstin);
    if (!v.ok) throw bad(v.error || "GSTIN is invalid.");
  }
  const stateCode = s(details.state_code, 2) || (gstin ? gstin.slice(0, 2) : "");
  if (stateCode && !gst.STATES[stateCode]) throw bad("Pick a valid state.");
  await ensureAccount(pool, key, now);
  const next = await withTx(pool, ACTOR, (tx) => patchAccount(tx, key, (c) => ({
    billing_details: {
      ...(c.billing_details || {}), name: s(details.name, 120), email, phone: s(details.phone, 40), tax_id: s(details.tax_id, 40), gstin, state_code: stateCode,
      legal_name: s(details.legal_name, 120), pan: s(details.pan, 10).toUpperCase(),
      address: { line1: s(details.address?.line1), city: s(details.address?.city, 80), state: s(details.address?.state, 80), postal_code: s(details.address?.postal_code, 12), country: s(details.address?.country, 2).toUpperCase() },
      ...(details.gst_seller !== undefined ? { gst_seller: details.gst_seller && typeof details.gst_seller === "object" ? { ...details.gst_seller, enabled: Boolean(details.gst_seller.enabled) } : null } : {}),
    },
  }), now));
  return { ok: true, account: await summaryOf(pool, next, now) };
}

/**
 * Platform admin: wallet balance or account credit up / down, idempotent per request id (port of adminAdjust).
 *   kind "wallet": amount_minor (+/-) to the wallet (ledger type "adjustment");  kind "credit": account credit.
 */
export async function adminAdjust(pool, key, { kind, amountMinor, reason, requestId, by = {} }, now = Date.now()) {
  const amount = Math.round(Number(amountMinor));
  if (!["wallet", "credit"].includes(kind)) throw bad("kind must be wallet or credit.");
  if (!Number.isSafeInteger(amount) || amount === 0 || Math.abs(amount) > 100000000) throw bad("Enter a non-zero amount in minor units.");
  const why = String(reason || "").trim();
  if (why.length < 3) throw bad("Give a reason for the adjustment.");
  const rid = String(requestId || "").replace(/[^A-Za-z0-9_-]/g, "").slice(0, 64);
  if (!rid) throw bad("request_id is required.");
  await ensureAccount(pool, key, now);
  return withTx(pool, ACTOR, async (tx) => {
    const id = `adj_${key}_${rid}`;
    const dup = await tx.query("SELECT data FROM billing_events WHERE type = 'admin.adjustment' AND data->>'id' = $1 LIMIT 1", [id]);
    if (dup.rows[0]) return { ok: true, duplicate: true, adjustment: dup.rows[0].data };
    const acc = await getAccount(tx, key, { forUpdate: true });
    let after;
    if (kind === "wallet") {
      const micros = amount * MICROS_PER_MINOR;
      const { rows } = await tx.query("UPDATE billing_accounts SET balance_micros = balance_micros + $2, updated_at = now() WHERE id = $1 RETURNING balance_micros", [key, micros]);
      after = Math.round(Number(rows[0].balance_micros) / MICROS_PER_MINOR);
      await tx.query(
        `INSERT INTO wallet_transactions (id, account_key, agency_id, type, ref, description, amount_micros, balance_after_micros, doc, created_at)
         VALUES ($1, $2, $3, 'adjustment', $4, $5, $6, $7, $8, to_timestamp($9 / 1000.0))`,
        [id, key, acc.agency_id || null, id, `Adjustment: ${why}`.slice(0, 200), micros, Number(rows[0].balance_micros), { by }, now],
      );
    } else {
      const credit = Math.max((Number(acc.credit_cents) || 0) + amount, 0);
      await saveAccount(tx, { ...acc, credit_cents: credit }, now);
      after = credit;
    }
    const adjustment = { id, kind, amount_minor: amount, currency: curOf(acc), reason: why, request_id: rid, by, balance_after_minor: after, created_at: new Date(now).toISOString() };
    await logEvent(tx, "admin.adjustment", acc, adjustment);
    return { ok: true, adjustment };
  });
}

/**
 * Platform admin: a wallet top-up paid offline (bank transfer / UPI): a paid wallet_topup invoice (receipt, GST tax
 * invoice when on) and the ledger credit, in one go. Idempotent per request id.
 */
export async function recordTopUp(pool, key, { amountMinor, method = "bank_transfer", reference = "", requestId, by = null }, now = Date.now()) {
  const amount = Math.round(Number(amountMinor));
  const acc = await ensureAccount(pool, key, now);
  const w = (await priceBook(pool, curOf(acc))).wallet();
  if (!(Number.isSafeInteger(amount) && amount >= w.topupMin && amount <= w.topupMax)) throw bad(`Top-up must be between ${fmtMoney(w.topupMin, curOf(acc))} and ${fmtMoney(w.topupMax, curOf(acc))}.`);
  const rid = String(requestId || "").replace(/[^A-Za-z0-9_-]/g, "").slice(0, 64);
  if (!rid) throw bad("request_id is required.");
  const { invoice } = await withTx(pool, ACTOR, async (tx) => createInvoice(tx, await getAccount(tx, key, { forUpdate: true }), {
    id: invoiceIdFor("tu", key, rid), type: "wallet_topup", description: "Wallet top-up", lines: [{ description: "Wallet top-up", amount_cents: amount }],
    on_paid: { kind: "wallet_credit", amount_micros: amount * MICROS_PER_MINOR, tx_type: "topup", tx_description: "Top-up (recorded by the platform)" }, by,
  }, now));
  const paid = await payInvoice(pool, invoice.id, { method, reference, by, now });
  return { ok: true, invoice: invoiceView(paid.invoice), wallet: walletView(paid.account || (await getAccount(pool, key))), duplicate: Boolean(paid.already) };
}

/** Platform admin: an invoice for anything (setup fee, custom plan, ...): lines [{ description, amount_cents }]. */
export async function createManualInvoice(pool, key, { lines, description = "", dueDays = 7, by = null, requestId = null }, now = Date.now()) {
  if (!Array.isArray(lines) || !lines.length || lines.length > 50) throw bad("Add 1 to 50 lines.");
  const clean = lines.map((l) => {
    const amt = Math.round(Number(l.amount_cents));
    const d = String(l.description || "").trim().slice(0, 200);
    if (!d || !Number.isSafeInteger(amt) || amt <= 0) throw bad("Every line needs a description and a positive amount.");
    return { description: d, amount_cents: amt };
  });
  await ensureAccount(pool, key, now);
  const { invoice } = await withTx(pool, ACTOR, async (tx) => createInvoice(tx, await getAccount(tx, key, { forUpdate: true }), {
    id: requestId ? invoiceIdFor("man", key, requestId) : undefined, type: "manual", description: String(description).slice(0, 200) || clean[0].description, lines: clean,
    due_at: now + Math.min(Math.max(Number(dueDays) || 7, 0), 90) * core.DAY, by,
  }, now));
  return { ok: true, invoice: invoiceView(invoice) };
}

/**
 * Platform admin: set an account's plan / status by hand (grandfathered agencies, complimentary plans, corrections).
 * Status changes outside the normal flow are logged; LOCK_CLEAR is applied when it becomes active / trialing.
 */
export async function adminSetPlan(pool, key, { status, planId, interval, periodEnd = null, trialEnd = null, reason = "", by = null }, now = Date.now()) {
  if (status && !core.VALID_STATUSES.includes(status)) throw bad(`Unknown status ${status}.`);
  if (planId && !core.getPlan(planId)) throw bad("Unknown plan.");
  if (interval && !core.INTERVALS.includes(interval)) throw bad("Interval must be monthly, quarterly or yearly.");
  if (String(reason || "").trim().length < 3) throw bad("Give a reason.");
  await ensureAccount(pool, key, now);
  const next = await withTx(pool, ACTOR, async (tx) => {
    const acc = await getAccount(tx, key, { forUpdate: true });
    const patch = { ...(planId ? { plan_id: planId, plan_kind: "platform" } : {}), ...(interval ? { interval } : {}) };
    if (status) {
      patch.status = status;
      if (["active", "trialing"].includes(status)) Object.assign(patch, LOCK_CLEAR, { final_reminder_at: null, purge_due_at: null });
      if (core.PURGEABLE_STATUSES.includes(status) && !acc.terminated_at) patch.terminated_at = now;
    }
    if (periodEnd !== null) { patch.current_period_end = periodEnd ? Date.parse(periodEnd) || null : null; if (!acc.current_period_start) patch.current_period_start = now; }
    if (trialEnd !== null) patch.trial_end = trialEnd ? Date.parse(trialEnd) || null : null;
    const saved = await saveAccount(tx, { ...acc, ...patch }, now);
    await logEvent(tx, "admin.plan_set", saved, { status: status || null, plan: planId || null, interval: interval || null, reason: String(reason).slice(0, 300), by });
    return saved;
  });
  await syncBillingLock(pool, key, now);
  return { ok: true, account: await summaryOf(pool, next, now) };
}

/** Platform admin suspends / lifts an agency (Agency.status "suspended" + BillingAccount.platform_suspended). */
export async function setPlatformSuspension(pool, agencyId, suspended, { by = null, reason = null } = {}, now = Date.now()) {
  const key = agencyKey(agencyId);
  await ensureAccount(pool, key, now);
  await withTx(pool, ACTOR, async (tx) => {
    const { rowCount } = await tx.query("UPDATE agencies SET status = $2, updated_at = now() WHERE id = $1", [agencyId, suspended ? "suspended" : "active"]);
    if (!rowCount) throw bad("Agency not found.");
    const acc = await patchAccount(tx, key, { platform_suspended: Boolean(suspended), ...(suspended ? { suspended_at: now, suspend_reason: reason } : { suspended_at: null, suspend_reason: null }) }, now);
    await logEvent(tx, suspended ? "agency.suspended" : "agency.unsuspended", acc, { by, reason });
  });
  await syncBillingLock(pool, key, now);
  return { ok: true, suspended: Boolean(suspended) };
}

export async function listLedger(db, key, { limit = 100, cursor = null, hideAgencyCost = false } = {}) {
  const lim = Math.min(Math.max(Number(limit) || 100, 1), 500);
  let after = null;
  if (cursor) { try { after = JSON.parse(Buffer.from(String(cursor), "base64url").toString("utf8")); } catch { after = null; } }
  const { rows } = await db.query(
    `SELECT * FROM wallet_transactions WHERE account_key = $1 ${after ? "AND (created_at, id) < ($3::timestamptz, $4)" : ""} ORDER BY created_at DESC, id DESC LIMIT $2`,
    after ? [key, lim + 1, after.t, after.id] : [key, lim + 1],
  );
  const page = rows.slice(0, lim).map((r) => {
    const extra = r.doc || {};
    const out = { id: r.id, account_key: r.account_key, agency_id: r.agency_id, sub_account_id: r.sub_account_id, type: r.type, category: r.category, ref: r.ref, description: r.description,
      amount_micros: Number(r.amount_micros), balance_after_micros: Number(r.balance_after_micros), event_id: r.event_id, created_at: r.created_at.toISOString(), ...extra };
    if (hideAgencyCost) for (const f of ["base_micros", "rebilled", "uncollected_micros", "event_id"]) delete out[f];
    return out;
  });
  const last = rows.length > lim ? rows[lim - 1] : null;
  return { transactions: page, next_cursor: last ? Buffer.from(JSON.stringify({ t: last.created_at.toISOString(), id: last.id })).toString("base64url") : null };
}

export async function listEvents(db, agencyId, limit = 30) {
  const { rows } = await db.query("SELECT id, type, account_key, agency_id, data, created_at FROM billing_events WHERE agency_id = $1 ORDER BY id DESC LIMIT $2", [agencyId, Math.min(Number(limit) || 30, 200)]);
  return rows.map((r) => ({ ...r, id: String(r.id), created_at: r.created_at.toISOString() }));
}

export async function overview(db, key, now = Date.now()) {
  const acc = await ensureAccount(db, key, now);
  return { account: await summaryOf(db, acc, now), payment_methods: [], invoices: (await listInvoices(db, key, { limit: 50 })).map(invoiceView) };
}

/** Platform admin: GST registration of the platform (BillingConfig/tax_profile). */
export async function saveTaxProfile(pool, input = {}, { by = null } = {}) {
  let profile;
  if (input.enabled === false) profile = { ...((await getConfig(pool, "tax_profile")) || {}), enabled: false };
  else {
    try { profile = { enabled: true, ...gst.cleanSellerProfile(input, { requireAddress: true }) }; } catch (err) { throw bad(err.message); }
    const s = (v, n = 200) => String(v ?? "").trim().slice(0, n);
    const email = s(input.email).toLowerCase();
    if (email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) throw bad("Enter a valid email for invoices.");
    Object.assign(profile, { name: s(input.name, 120) || profile.trade_name || profile.legal_name, email, phone: s(input.phone, 40) });
  }
  profile.updated_at = new Date().toISOString();
  profile.updated_by = by;
  await setConfig(pool, "tax_profile", profile, by);
  return { ok: true, profile };
}

export async function saveTrialPolicy(pool, { trial_days: days } = {}, { by = null } = {}) {
  const n = Number(days);
  if (!(Number.isInteger(n) && n >= core.MIN_TRIAL_DAYS && n <= core.MAX_TRIAL_DAYS)) throw bad(`Trial length must be ${core.MIN_TRIAL_DAYS} to ${core.MAX_TRIAL_DAYS} days.`);
  const cur = (await getConfig(pool, "trial_policy")) || {};
  await setConfig(pool, "trial_policy", { ...cur, trial_days: n }, by);
  return { trial: { trial_days: n } };
}

export { ensureAccount, getAccount, agencyKey, subKey };
