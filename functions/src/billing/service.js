/**
 * Billing service (provider-agnostic, Firestore-backed).
 *
 * createBillingService({ db, provider, clock }) -> service object.
 * `db` is the Admin Firestore instance (or a test fake), `provider` is the
 * payment adapter from provider.js, `clock` returns epoch ms (injectable so
 * tests / the sandbox can time-travel).
 *
 * Collections (all written ONLY from here, never from the browser):
 *   BillingAccount/{agency_<id> | sub_<id>}   subscription, wallet, settings
 *   BillingPaymentMethod/{id}                 brand/last4/expiry only - never a PAN
 *   BillingInvoice/{id}                       every charge attempt, paid or failed
 *   WalletTransaction/{id}                    immutable wallet ledger
 *   BillingUsage/{agency_<id>_<YYYYMM>}       monthly usage roll-up (+ per sub-account)
 *   BillingEvent/{id}                         Stripe-style event log (stand-in for webhooks)
 *   SaasPlan, SaasSubscription                agency reselling (SaaS mode)
 */
const core = require("./core");
const { createLifecycle } = require("./lifecycle");
const { ensureDefaultPipelines } = require("../lib/pipelines");

class BillingError extends Error {
  constructor(code, message) {
    super(message);
    this.name = "BillingError";
    this.code = code; // maps 1:1 to HttpsError codes in api.js
  }
}
const bad = (msg) => new BillingError("invalid-argument", msg);
const precondition = (msg) => new BillingError("failed-precondition", msg);

const strip = (o) => {
  const { id, ...rest } = o;
  return rest;
};

function createBillingService({ db, provider, clock = () => Date.now(), lifecycle = null }) {
  const col = (n) => db.collection(n);
  const iso = (ms) => new Date(ms).toISOString();
  const lc = lifecycle || createLifecycle({ db, clock });

  // ------------------------------------------------------------ accounts ----
  const agencyKey = (id) => `agency_${id}`;
  const subKey = (id) => `sub_${id}`;

  async function getAccount(key) {
    const snap = await col("BillingAccount").doc(key).get();
    return snap.exists ? { id: key, ...snap.data() } : null;
  }

  async function saveAccount(acc) {
    acc.updated_at = iso(clock());
    await col("BillingAccount").doc(acc.id).set(strip(acc));
    return acc;
  }

  async function ensureAccount(key) {
    const existing = await getAccount(key);
    if (existing) return existing;

    const isAgency = key.startsWith("agency_");
    const ownerId = key.replace(/^(agency|sub)_/, "");
    let agencyId = isAgency ? ownerId : null;
    let name = "";
    let email = "";
    if (isAgency) {
      const a = await col("Agency").doc(ownerId).get();
      if (a.exists) { name = a.data().name || ""; email = a.data().owner_email || ""; }
    } else {
      const s = await col("SubAccount").doc(ownerId).get();
      if (s.exists) { agencyId = s.data().agency_id || null; name = s.data().name || ""; email = s.data().email || s.data().owner_email || ""; }
    }

    const cust = await provider.createCustomer({ email, name });
    const now = clock();
    const acc = {
      id: key,
      scope: isAgency ? "agency" : "subaccount",
      owner_id: ownerId,
      agency_id: agencyId,
      customer_id: cust.id,
      plan_kind: "platform",
      plan_id: isAgency ? core.DEFAULT_TRIAL_PLAN : null,
      interval: "monthly",
      // GoHighLevel: a card is required to start the free trial. Until one is added the
      // agency is "incomplete" and sees only the start-trial screen.
      status: isAgency ? "incomplete" : "none",
      trial_end: null,
      current_period_start: null,
      current_period_end: null,
      cancel_at_period_end: false,
      addons: {},
      credit_cents: 0,
      default_payment_method_id: null,
      attempt_count: 0,
      next_retry_at: null,
      billing_details: { name, email, phone: "", tax_id: "", address: { line1: "", city: "", state: "", postal_code: "", country: "" } },
      wallet: {
        balance_micros: 0,
        auto_recharge: { enabled: false, threshold_cents: 1000, amount_cents: 2500 },
        block_on_empty: true, // GHL: messaging stops when the wallet runs out
      },
      rebilling: { enabled: false, markup_percent: 0 },
      earnings_micros: 0,
      stripe_connect: { connected: false },
      created_at: iso(now),
    };
    try {
      await col("BillingAccount").doc(key).create(strip(acc));
    } catch (err) {
      const again = await getAccount(key); // lost a creation race
      if (again) return again;
      throw err;
    }
    await emit("customer.created", acc, { customer: cust.id });
    return acc;
  }

  async function emit(type, acc, data = {}) {
    try {
      await col("BillingEvent").add({
        type,
        account_key: acc?.id || null,
        agency_id: acc?.agency_id || null,
        data,
        created_at: iso(clock()),
      });
    } catch (e) {
      console.warn("[billing] event log failed:", e.message);
    }
  }

  // ----------------------------------------------------- payment methods ----
  async function listPaymentMethods(key) {
    const snap = await col("BillingPaymentMethod").where("account_key", "==", key).get();
    return snap.docs
      .map((d) => ({ id: d.id, ...d.data() }))
      .sort((a, b) => (a.created_at < b.created_at ? -1 : 1));
  }

  async function getPaymentMethod(id, key) {
    if (!id) return null;
    const snap = await col("BillingPaymentMethod").doc(id).get();
    if (!snap.exists || snap.data().account_key !== key) return null;
    return { id, ...snap.data() };
  }

  async function addPaymentMethod(key, cardInput, { makeDefault = false } = {}) {
    const acc = await ensureAccount(key);
    // Live Stripe: the browser already tokenised the card (Stripe Elements + SetupIntent); we only get a pm_ id
    // and read the brand / last 4 / expiry back from Stripe. Test mode validates Stripe's test-card numbers.
    const live = provider.name === "stripe";
    let v;
    if (live) {
      if (!/^pm_[A-Za-z0-9_]+$/.test(String(cardInput?.payment_method_id || ""))) throw bad("Add the card with the secure card form.");
      v = { ok: true, card: { payment_method_id: String(cardInput.payment_method_id) } };
    } else {
      v = core.validateCard(cardInput, clock());
      if (!v.ok) throw bad(v.error);
    }
    let attached;
    try {
      attached = await provider.attachCard(acc.customer_id, v.card);
    } catch (err) {
      throw new BillingError("failed-precondition", err.message || "Your card was declined.");
    }
    if (live) v.card = attached.card;
    const existing = await listPaymentMethods(key);
    if (existing.some((p) => p.brand === v.card.brand && p.last4 === v.card.last4 && p.exp_month === v.card.exp_month && p.exp_year === v.card.exp_year)) {
      throw bad("This card is already saved.");
    }
    const isDefault = makeDefault || existing.length === 0;
    if (live && existing.some((p) => p.provider_id === attached.id)) throw bad("This card is already saved.");
    const pm = { account_key: key, provider_id: attached.id, ...v.card, is_default: isDefault, created_at: iso(clock()) };
    const ref = await col("BillingPaymentMethod").add(pm);
    if (isDefault) await applyDefault(acc, ref.id, existing);
    await emit("payment_method.attached", acc, { payment_method: attached.id, last4: v.card.last4 });

    // A card that now works clears a past-due subscription (Stripe: "update payment method then retry").
    if (acc.status === "past_due" && v.card.behavior !== "fail_on_charge" && v.card.behavior !== "insufficient_funds") {
      await retryOpenInvoice(key).catch(() => {});
    }
    return { id: ref.id, ...pm };
  }

  async function applyDefault(acc, pmId, existing) {
    for (const p of existing) {
      if (p.id !== pmId && p.is_default) await col("BillingPaymentMethod").doc(p.id).set({ ...strip(p), is_default: false });
    }
    const snap = await col("BillingPaymentMethod").doc(pmId).get();
    if (snap.exists && !snap.data().is_default) await col("BillingPaymentMethod").doc(pmId).set({ ...snap.data(), is_default: true });
    acc.default_payment_method_id = pmId;
    await saveAccount(acc);
  }

  async function setDefaultPaymentMethod(key, pmId) {
    const acc = await ensureAccount(key);
    const pm = await getPaymentMethod(pmId, key);
    if (!pm) throw bad("Payment method not found.");
    await applyDefault(acc, pmId, await listPaymentMethods(key));
    return { ok: true };
  }

  async function removePaymentMethod(key, pmId) {
    const acc = await ensureAccount(key);
    const pm = await getPaymentMethod(pmId, key);
    if (!pm) throw bad("Payment method not found.");
    const all = await listPaymentMethods(key);
    const others = all.filter((p) => p.id !== pmId);
    const needsCard = ["active", "past_due"].includes(acc.status) || acc.wallet?.auto_recharge?.enabled;
    if (needsCard && others.length === 0) {
      throw precondition("Add another card before removing this one: it is used for your subscription or wallet auto-recharge.");
    }
    await provider.detachCard(pm.provider_id);
    await col("BillingPaymentMethod").doc(pmId).delete();
    if (acc.default_payment_method_id === pmId) {
      acc.default_payment_method_id = null;
      await saveAccount(acc);
      if (others[0]) await applyDefault(acc, others[0].id, others);
    }
    await emit("payment_method.detached", acc, { last4: pm.last4 });
    return { ok: true };
  }

  // ------------------------------------------------------------- billing ----
  /**
   * Charges the default card for `lines`, writes an invoice either way and
   * returns { ok, invoice }. Applies customer credit first (Stripe customer
   * balance). Mutates `acc` (credit) - caller must saveAccount.
   */
  /**
   * A SaaS client pays the agency, not the platform: with live Stripe the charge is a destination charge to the
   * agency's connected account (the card stays on the platform customer). Null for everyone else.
   */
  async function saasDestination(acc) {
    if (acc?.plan_kind !== "saas" || !acc.agency_id) return null;
    const agency = await getAccount(agencyKey(acc.agency_id));
    return agency?.stripe_connect?.connected ? agency.stripe_connect.account_id || null : null;
  }

  async function bill(acc, { type, description, lines, now = clock(), pmId = null, meta = {} }) {
    const all = lines.map((l) => ({ ...l }));
    const total = all.reduce((s, l) => s + l.amount_cents, 0);
    let creditUsed = 0;
    if (total > 0 && acc.credit_cents > 0) {
      creditUsed = Math.min(acc.credit_cents, total);
      all.push({ description: "Account credit applied", amount_cents: -creditUsed });
    }
    const due = total - creditUsed;
    let result = { ok: true, id: null };
    let pm = null;
    if (due > 0) {
      pm = await getPaymentMethod(pmId || acc.default_payment_method_id, acc.id);
      if (!pm) {
        result = { ok: false, failure_code: "no_payment_method", failure_message: "No payment method on file." };
      } else {
        result = await provider.charge({
          customerId: acc.customer_id,
          paymentMethodId: pm.provider_id,
          behavior: pm.behavior,
          amount: due,
          currency: "usd",
          description,
          idempotencyKey: meta.idempotencyKey,
          transferTo: await saasDestination(acc),
        });
      }
    }
    if (result.ok) {
      acc.credit_cents = (acc.credit_cents || 0) - creditUsed + (total < 0 ? -total : 0);
    }
    const inv = {
      account_key: acc.id,
      agency_id: acc.agency_id,
      type,
      description,
      lines: all,
      subtotal_cents: total,
      total_cents: Math.max(due, 0),
      currency: "usd",
      status: result.ok ? "paid" : "open",
      payment_method: pm ? { brand: pm.brand, last4: pm.last4 } : null,
      provider_charge_id: result.id || null,
      failure_code: result.failure_code || null,
      failure_message: result.failure_message || null,
      attempt_count: 1,
      number: `INV-${new Date(now).getUTCFullYear()}${String(new Date(now).getUTCMonth() + 1).padStart(2, "0")}-${Math.random().toString(36).slice(2, 8).toUpperCase()}`,
      created_at: iso(now),
      paid_at: result.ok ? iso(now) : null,
      period_start: acc.current_period_start ? iso(acc.current_period_start) : null,
      period_end: acc.current_period_end ? iso(acc.current_period_end) : null,
      ...meta.invoice,
    };
    const ref = await col("BillingInvoice").add(inv);
    await emit(result.ok ? "invoice.paid" : "invoice.payment_failed", acc, { invoice: ref.id, amount: due, failure: result.failure_code || null });
    return { ok: result.ok, invoice: { id: ref.id, ...inv }, failure: result.ok ? null : { code: result.failure_code, message: result.failure_message } };
  }

  /** A failed one-off charge (plan change, add-on, top-up) must not linger as an "open" invoice to be retried later. */
  async function voidInvoice(inv) {
    if (!inv?.id) return;
    await col("BillingInvoice").doc(inv.id).set({ ...strip(inv), status: "void", failure_code: inv.failure_code || null });
  }

  const addonsCents = (acc, interval = acc.interval) =>
    Object.keys(acc.addons || {}).reduce((s, id) => s + (core.getAddon(id)?.price_monthly || 0), 0) * (interval === "yearly" ? 12 : 1);

  function renewalLines(acc, now) {
    if (acc.pause?.active) return [{ description: "Pause Account plan (monthly)", amount_cents: core.PAUSE_PRICE_CENTS }];
    const label = acc.plan_kind === "saas" ? acc.plan_name || "Plan" : core.getPlan(acc.plan_id)?.name || "Plan";
    const lines = [{ description: `${label} (${acc.interval === "yearly" ? "yearly" : "monthly"})`, amount_cents: core.accountBasePrice(acc) }];
    for (const id of Object.keys(acc.addons || {})) {
      const a = core.getAddon(id);
      if (a) lines.push({ description: `Add-on: ${a.name}`, amount_cents: a.price_monthly * (acc.interval === "yearly" ? 12 : 1) });
    }
    void now;
    return lines;
  }

  // -------------------------------------------------------- subscription ----
  function planChangeQuote(acc, { planId, interval }, now = clock()) {
    const plan = core.getPlan(planId);
    if (!plan) throw bad("Unknown plan.");
    if (!["monthly", "yearly"].includes(interval)) throw bad("Interval must be monthly or yearly.");
    const newPrice = core.planPrice(plan, interval);
    const live = acc.status === "active" && acc.plan_kind === "platform";
    if (!live) {
      return { mode: "start", lines: [{ description: `${plan.name} (${interval})`, amount_cents: newPrice }], plan, interval, net_cents: newPrice, period_start: now, period_end: core.addPeriod(now, interval) };
    }
    if (acc.plan_id === planId && acc.interval === interval) throw bad("You are already on this plan.");
    const oldPlan = core.getPlan(acc.plan_id);
    const oldPrice = core.accountBasePrice(acc);
    const resetAnchor = acc.interval !== interval;
    const p = core.prorate({
      oldPrice, newPrice,
      periodStart: acc.current_period_start, periodEnd: acc.current_period_end, now,
    });
    const lines = [
      { description: `Unused time on ${oldPlan?.name || "previous plan"}`, amount_cents: -p.credit },
      { description: `${resetAnchor ? "New billing period" : "Remaining time"} on ${plan.name} (${interval})`, amount_cents: resetAnchor ? newPrice : p.charge },
    ];
    const net = lines.reduce((s, l) => s + l.amount_cents, 0);
    return {
      mode: "change", lines, plan, interval, net_cents: net,
      period_start: resetAnchor ? now : acc.current_period_start,
      period_end: resetAnchor ? core.addPeriod(now, interval) : acc.current_period_end,
    };
  }

  /** GHL: before moving to a smaller plan you must get under its limits (e.g. Starter = 3 sub-accounts). */
  async function assertFitsPlan(acc, plan) {
    if (acc.scope !== "agency") return;
    const max = plan.limits?.sub_accounts;
    if (max === undefined || max === -1) return;
    const used = (await countAgency(acc.owner_id)).sub_accounts;
    if (used > max) {
      throw precondition(`The ${plan.name} plan includes ${max} sub-account${max === 1 ? "" : "s"} and you have ${used}. Delete ${used - max} sub-account${used - max === 1 ? "" : "s"} before switching to ${plan.name}.`);
    }
  }

  async function previewPlanChange(key, { planId, interval }) {
    const acc = await ensureAccount(key);
    const q = planChangeQuote(acc, { planId, interval });
    let blocked = null;
    try { await assertFitsPlan(acc, q.plan); } catch (e) { blocked = e.message; }
    return { mode: q.mode, lines: q.lines, net_cents: q.net_cents, period_end: iso(q.period_end), credit_cents: acc.credit_cents || 0, blocked_reason: blocked };
  }

  /** Clears every "locked / paused / dunning" marker once an account is paid up again. */
  function clearLockState(acc) {
    Object.assign(acc, {
      trial_end: null, cancel_at_period_end: false, canceled_at: null, terminated_at: null, deletion_reminders_sent: [],
      attempt_count: 0, next_retry_at: null, last_failure: null, past_due_since: null, pause: null,
    });
  }

  /**
   * Signup step 2 (GHL): pick a plan, add a card -> 14-day free trial on that plan.
   * Nothing is charged now; the plan is billed automatically when the trial ends.
   */
  /** Founding-member offer: seats left and whether it is open (BillingConfig/founding { seats, claimed, enabled }). */
  async function foundingOffer() {
    const snap = await col("BillingConfig").doc("founding").get();
    const cfg = snap.exists ? snap.data() : {};
    const seats = Number(cfg.seats ?? core.FOUNDING_SEATS), claimed = Number(cfg.claimed || 0);
    return { enabled: cfg.enabled !== false, seats, claimed, left: Math.max(0, seats - claimed), days: core.FOUNDING_DAYS };
  }

  async function startTrial(key, { planId = core.DEFAULT_TRIAL_PLAN, interval = "monthly", card = null, founding = false } = {}) {
    const acc = await ensureAccount(key);
    if (acc.scope !== "agency") throw precondition("Only agencies start a platform trial.");
    if (acc.status !== "incomplete") throw precondition("Your free trial has already been used. Choose a plan to continue.");
    const plan = core.getPlan(planId);
    if (!plan) throw bad("Unknown plan.");
    if (!["monthly", "yearly"].includes(interval)) throw bad("Interval must be monthly or yearly.");
    if (card) await addPaymentMethod(key, card, { makeDefault: true });
    const fresh = await getAccount(key);
    let days = core.TRIAL_DAYS;
    if (founding) {
      // Claim one founding seat atomically: a free year, no card needed up front.
      const ref = col("BillingConfig").doc("founding");
      await db.runTransaction(async (tx) => {
        const s = await tx.get(ref); const cfg = s.exists ? s.data() : {};
        const seats = Number(cfg.seats ?? core.FOUNDING_SEATS), claimed = Number(cfg.claimed || 0);
        if (cfg.enabled === false || claimed >= seats) throw precondition("All founding-member places have been taken.");
        tx.set(ref, { seats, claimed: claimed + 1, enabled: cfg.enabled !== false }, { merge: true });
      });
      days = core.FOUNDING_DAYS;
    } else if (!fresh.default_payment_method_id) {
      throw precondition("Add a card to start your free trial. You won't be charged until the trial ends.");
    }
    const now = clock();
    Object.assign(fresh, {
      status: "trialing", plan_id: plan.id, interval,
      trial_end: now + days * core.DAY, current_period_start: now, current_period_end: now + days * core.DAY,
      trial_started_at: iso(now), founding_member: Boolean(founding), ...(founding ? { founding_joined_at: iso(now) } : {}),
    });
    await saveAccount(fresh);
    await emit("customer.subscription.created", fresh, { plan: plan.id, interval, trial: true });
    return { ok: true, account: summarize(fresh) };
  }

  async function subscribe(key, { planId, interval = "monthly", paymentMethodId = null }) {
    const acc = await ensureAccount(key);
    if (acc.scope !== "agency") throw precondition("Only agencies can subscribe to a platform plan.");
    const now = clock();
    const q = planChangeQuote(acc, { planId, interval }, now);
    await assertFitsPlan(acc, q.plan);
    const pm = paymentMethodId || acc.default_payment_method_id;
    if (!pm) throw precondition("Add a payment method before subscribing.");

    const lines = [...q.lines];
    if (q.mode === "start") {
      for (const id of Object.keys(acc.addons || {})) {
        const a = core.getAddon(id);
        if (a) lines.push({ description: `Add-on: ${a.name}`, amount_cents: a.price_monthly * (interval === "yearly" ? 12 : 1) });
      }
    }
    const description = q.mode === "start" ? `${q.plan.name} subscription` : `Plan change to ${q.plan.name}`;
    const prior = { plan_id: acc.plan_id, interval: acc.interval, status: acc.status, start: acc.current_period_start, end: acc.current_period_end };
    // Apply the new period before billing so the invoice carries the right dates.
    acc.plan_id = q.plan.id;
    acc.interval = interval;
    acc.current_period_start = q.period_start;
    acc.current_period_end = q.period_end;
    const res = await bill(acc, { type: q.mode === "start" ? "subscription" : "proration", description, lines, now, pmId: pm });
    if (!res.ok) {
      await voidInvoice(res.invoice);
      acc.plan_id = prior.plan_id; acc.interval = prior.interval;
      acc.current_period_start = prior.start; acc.current_period_end = prior.end;
      await saveAccount(acc);
      throw new BillingError("failed-precondition", res.failure.message || "Payment failed.");
    }
    acc.status = "active";
    clearLockState(acc);
    await saveAccount(acc);
    await emit(prior.status === "active" ? "customer.subscription.updated" : "customer.subscription.created", acc, { plan: q.plan.id, interval });
    return { ok: true, invoice: res.invoice, account: summarize(acc) };
  }

  async function cancelSubscription(key, { immediately = false, reason = "user_canceled" } = {}) {
    const acc = await ensureAccount(key);
    if (!["active", "trialing", "past_due", "suspended", "paused", "incomplete"].includes(acc.status)) throw precondition("There is no active subscription to cancel.");
    const now = clock();
    if (immediately || ["trialing", "past_due", "suspended", "paused", "incomplete"].includes(acc.status)) {
      acc.status = "canceled";
      acc.canceled_at = now;
      acc.terminated_at = now;
      acc.cancel_at_period_end = false;
      acc.cancel_reason = reason;
      acc.next_retry_at = null;
      acc.pause = null;
    } else {
      acc.cancel_at_period_end = true;
      acc.cancel_reason = reason;
    }
    await saveAccount(acc);
    await emit(acc.status === "canceled" ? "customer.subscription.deleted" : "customer.subscription.updated", acc, { cancel_at_period_end: acc.cancel_at_period_end, reason });
    return { ok: true, account: summarize(acc) };
  }

  async function adminCancelSubscription(key, { reason = "admin_action", immediately = true } = {}) {
    const acc = await ensureAccount(key);
    const now = clock();
    if (immediately) {
      acc.status = "canceled";
      acc.canceled_at = now;
      acc.terminated_at = now;
      acc.pause = null;
      acc.cancel_at_period_end = false;
      acc.cancel_reason = reason;
      acc.canceled_by = "admin";
      acc.next_retry_at = null;
    } else {
      acc.cancel_at_period_end = true;
      acc.cancel_reason = reason;
      acc.canceled_by = "admin";
    }
    await saveAccount(acc);
    await emit(acc.status === "canceled" ? "customer.subscription.deleted" : "customer.subscription.updated", acc, {
      admin: true,
      reason,
      cancel_at_period_end: acc.cancel_at_period_end,
    });
    return { ok: true, account: summarize(acc) };
  }

  /**
   * GoHighLevel "Pause Account" plan: $27/month, charged now. The agency and every sub-account
   * are locked out, published workflows go to draft, SaaS client subscriptions are cancelled
   * (and do not restart on resume). Data is kept for as long as the pause plan is paid.
   */
  async function pauseSubscription(key, { reason = "user_requested" } = {}) {
    const acc = await ensureAccount(key);
    if (acc.scope !== "agency") throw precondition("Only agencies can pause their account.");
    if (acc.status !== "active") throw precondition("Only an active, paid subscription can be paused.");
    const now = clock();
    const prior = { start: acc.current_period_start, end: acc.current_period_end };
    acc.current_period_start = now;
    acc.current_period_end = core.addPeriod(now, "monthly");
    const res = await bill(acc, { type: "subscription", description: "Account pause", lines: [{ description: "Pause Account plan (monthly)", amount_cents: core.PAUSE_PRICE_CENTS }], now });
    if (!res.ok) {
      await voidInvoice(res.invoice);
      acc.current_period_start = prior.start; acc.current_period_end = prior.end;
      await saveAccount(acc);
      throw new BillingError("failed-precondition", res.failure.message || "Payment failed.");
    }
    acc.pause = { active: true, since: now, reason: String(reason || "").slice(0, 300), resume_plan_id: acc.plan_id, resume_interval: acc.interval };
    acc.status = "paused";
    acc.cancel_at_period_end = false;
    await saveAccount(acc);
    const subIds = await lc.agencySubAccountIds(acc.owner_id);
    const drafted = await lc.draftWorkflows(subIds, "agency_paused");
    const saas = await col("SaasSubscription").where("agency_id", "==", acc.owner_id).limit(1000).get();
    let saasCanceled = 0;
    for (const d of saas.docs) {
      const subAcc = await getAccount(subKey(d.data().sub_account_id));
      if (!subAcc || !["active", "trialing", "past_due"].includes(subAcc.status)) continue;
      Object.assign(subAcc, { status: "canceled", canceled_at: now, terminated_at: now, cancel_reason: "agency_paused", next_retry_at: null, cancel_at_period_end: false });
      await saveAccount(subAcc);
      await col("SaasSubscription").doc(d.id).set({ ...d.data(), status: "canceled" });
      saasCanceled++;
    }
    await emit("customer.subscription.paused", acc, { reason, workflows_drafted: drafted, saas_canceled: saasCanceled });
    return { ok: true, account: summarize(acc), invoice: res.invoice, workflows_drafted: drafted, saas_canceled: saasCanceled };
  }

  /** "Reactivate Account" from the pause plan: bills the original plan for a fresh period, access returns at once. */
  async function reactivatePaused(acc, { planId = null, interval = null } = {}) {
    const plan = core.getPlan(planId || acc.pause?.resume_plan_id || acc.plan_id);
    if (!plan) throw bad("Unknown plan.");
    await assertFitsPlan(acc, plan);
    const iv = interval || acc.pause?.resume_interval || "monthly";
    const now = clock();
    const prior = { plan_id: acc.plan_id, interval: acc.interval, start: acc.current_period_start, end: acc.current_period_end };
    Object.assign(acc, { plan_id: plan.id, interval: iv, current_period_start: now, current_period_end: core.addPeriod(now, iv) });
    const res = await bill(acc, { type: "subscription", description: `${plan.name} subscription (reactivated)`, lines: renewalLines({ ...acc, pause: null }, now), now });
    if (!res.ok) {
      await voidInvoice(res.invoice);
      Object.assign(acc, { plan_id: prior.plan_id, interval: prior.interval, current_period_start: prior.start, current_period_end: prior.end });
      await saveAccount(acc);
      throw new BillingError("failed-precondition", res.failure.message || "Payment failed.");
    }
    acc.status = "active";
    clearLockState(acc);
    await saveAccount(acc);
    await emit("customer.subscription.resumed", acc, { plan: plan.id, from: "pause" });
    return { ok: true, account: summarize(acc), invoice: res.invoice };
  }

  async function resumeSubscription(key, opts = {}) {
    const acc = await ensureAccount(key);
    const now = clock();
    if (acc.status === "paused" || (acc.status === "past_due" && acc.pause?.active)) return reactivatePaused(acc, opts);
    if (acc.status === "suspended") {
      // Suspension (chargeback / policy) is lifted by the platform, never by the suspended account itself.
      if (!opts.admin) throw new BillingError("permission-denied", "This account is suspended. Contact support to restore it.");
      acc.status = acc.previous_status || (acc.trial_end && acc.trial_end > now ? "trialing" : "active");
      acc.suspended_at = null;
      acc.suspension_reason = null;
      acc.previous_status = null;
      await saveAccount(acc);
      await emit("customer.subscription.resumed", acc, {});
      return { ok: true, account: summarize(acc) };
    }
    if (!(acc.status === "active" && acc.cancel_at_period_end)) throw precondition("This subscription is not scheduled to cancel or suspended.");
    acc.cancel_at_period_end = false;
    await saveAccount(acc);
    await emit("customer.subscription.updated", acc, { cancel_at_period_end: false });
    return { ok: true, account: summarize(acc) };
  }

  async function refundSubscription(invoiceId, { amountCents = null, reason = "requested_by_customer" } = {}) {
    const snap = await col("BillingInvoice").doc(invoiceId).get();
    if (!snap.exists) throw bad("Invoice not found.");
    const inv = { id: snap.id, ...snap.data() };
    if (inv.status === "refunded" || (inv.refunded_cents && inv.refunded_cents >= inv.total_cents)) {
      throw precondition("This invoice has already been fully refunded.");
    }
    if (inv.status !== "paid" && inv.status !== "partially_refunded") {
      throw precondition("Only paid invoices can be refunded.");
    }
    const alreadyRefunded = inv.refunded_cents || 0;
    const refundable = (inv.total_cents || 0) - alreadyRefunded;
    if (refundable <= 0) throw precondition("This invoice has already been fully refunded.");
    const refundAmount = amountCents !== null ? Math.min(Math.max(Number(amountCents) || 0, 0), refundable) : refundable;
    if (refundAmount <= 0) throw bad("Refund amount must be greater than 0.");

    if (inv.provider_charge_id && provider.refund) {
      await provider.refund(inv.provider_charge_id, refundAmount);
    }
    const newRefundedTotal = alreadyRefunded + refundAmount;
    const newStatus = newRefundedTotal >= inv.total_cents ? "refunded" : "partially_refunded";
    const now = clock();
    const updated = {
      ...strip(inv),
      status: newStatus,
      refunded_cents: newRefundedTotal,
      refund_reason: reason,
      refunded_at: iso(now),
    };
    await col("BillingInvoice").doc(invoiceId).set(updated);
    const acc = await getAccount(inv.account_key);
    if (acc) {
      await emit("charge.refunded", acc, { invoice: invoiceId, amount_cents: refundAmount, reason });
    }
    return { ok: true, invoice_id: invoiceId, refunded_cents: refundAmount, status: newStatus };
  }

  async function recordChargeback(key, { chargeId = null, amountCents = 0, reason = "disputed" } = {}) {
    const acc = await ensureAccount(key);
    const now = clock();
    acc.previous_status = acc.status;
    acc.status = "suspended";
    acc.suspended_at = now;
    acc.suspension_reason = `chargeback_${reason}`;
    await saveAccount(acc);
    const dispute = {
      account_key: key,
      agency_id: acc.agency_id,
      charge_id: chargeId,
      amount_cents: amountCents,
      reason,
      status: "under_review",
      created_at: iso(now),
    };
    const ref = await col("BillingDispute").add(dispute);
    await emit("charge.dispute.created", acc, { dispute_id: ref.id, charge_id: chargeId, amount_cents: amountCents, reason });
    return { ok: true, dispute_id: ref.id, account: summarize(acc) };
  }

  async function getCardExpirationAlert(key) {
    const acc = await getAccount(key);
    if (!acc || !acc.default_payment_method_id) return { expiring_soon: false, card: null };
    const pm = await getPaymentMethod(acc.default_payment_method_id, key);
    if (!pm) return { expiring_soon: false, card: null };
    const expiringSoon = core.isCardExpiringSoon(pm, clock());
    return {
      expiring_soon: expiringSoon,
      card: {
        id: pm.id,
        brand: pm.brand,
        last4: pm.last4,
        exp_month: pm.exp_month,
        exp_year: pm.exp_year,
      },
    };
  }

  async function setAddon(key, addonId, enabled) {
    const acc = await ensureAccount(key);
    const addon = core.getAddon(addonId);
    if (!addon) throw bad("Unknown add-on.");
    const has = Boolean(acc.addons?.[addonId]);
    if (enabled === has) return { ok: true, account: summarize(acc) };
    if (acc.scope !== "agency") throw precondition("Add-ons are available on agency accounts.");
    if (!["active", "trialing"].includes(acc.status)) throw precondition("Subscribe to a plan before adding add-ons.");
    const now = clock();
    if (enabled) {
      if (acc.status === "active") {
        const price = addon.price_monthly * (acc.interval === "yearly" ? 12 : 1);
        const frac = core.prorate({ oldPrice: 0, newPrice: price, periodStart: acc.current_period_start, periodEnd: acc.current_period_end, now });
        const res = await bill(acc, {
          type: "addon", description: `Add-on: ${addon.name}`,
          lines: [{ description: `${addon.name} (prorated)`, amount_cents: frac.charge }], now,
        });
        if (!res.ok) { await voidInvoice(res.invoice); await saveAccount(acc); throw new BillingError("failed-precondition", res.failure.message); }
      }
      acc.addons = { ...(acc.addons || {}), [addonId]: { added_at: iso(now) } };
    } else {
      const next = { ...(acc.addons || {}) };
      delete next[addonId];
      acc.addons = next;
    }
    await saveAccount(acc);
    await emit("customer.subscription.updated", acc, { addon: addonId, enabled });
    return { ok: true, account: summarize(acc) };
  }

  /**
   * A subscription payment failed. GoHighLevel: access continues for GRACE_DAYS from the first
   * failure, retries continue until DUNNING_WINDOW_DAYS, then the account is locked ("unpaid")
   * and the retention clock starts. Mutates `acc` (caller saves).
   */
  async function markPaymentFailed(acc, failure, now) {
    const firstFailure = acc.status !== "past_due";
    if (!acc.past_due_since) acc.past_due_since = now;
    acc.attempt_count = (acc.attempt_count || 0) + 1;
    acc.last_failure = failure;
    const windowEnd = acc.past_due_since + core.DUNNING_WINDOW_DAYS * core.DAY;
    if (now >= windowEnd) {
      acc.status = "unpaid"; acc.next_retry_at = null; acc.terminated_at = now; acc.pause = null;
      await emit("customer.subscription.updated", acc, { status: "unpaid" });
    } else {
      acc.status = "past_due";
      const gap = core.DUNNING_RETRY_DAYS[Math.min(acc.attempt_count - 1, core.DUNNING_RETRY_DAYS.length - 1)] * core.DAY;
      acc.next_retry_at = Math.min(now + gap, windowEnd);
    }
    // SaaS auto-pause: the client's published workflows go to draft when it gets locked.
    if (firstFailure && acc.scope === "subaccount" && acc.plan_kind === "saas" && acc.agency_id) {
      const settings = await saasSettings(acc.agency_id);
      if (settings.auto_pause) await lc.draftWorkflows([acc.owner_id], "saas_payment_failed");
    }
  }

  /** Attempts a renewal (or a dunning retry). Used by the scheduler and the sandbox. */
  async function renew(key, now = clock()) {
    const acc = await getAccount(key);
    if (!acc) return { skipped: "no_account" };

    if (acc.status === "active" && acc.cancel_at_period_end && now >= acc.current_period_end) {
      acc.status = "canceled"; acc.canceled_at = now; acc.terminated_at = now; acc.cancel_at_period_end = false;
      await saveAccount(acc);
      await emit("customer.subscription.deleted", acc, { reason: "period_end" });
      return { result: "canceled" };
    }

    const trialDue = acc.status === "trialing" && acc.trial_end && now >= acc.trial_end;
    const periodDue = (acc.status === "active" || acc.status === "paused") && now >= acc.current_period_end;
    const retryDue = acc.status === "past_due" && (!acc.next_retry_at || now >= acc.next_retry_at);
    if (!(trialDue || periodDue || retryDue)) return { skipped: "not_due" };

    if (retryDue) {
      const open = (await listInvoices(key)).find((i) => i.status === "open" && ["subscription", "saas"].includes(i.type));
      if (open) {
        try {
          await retryOpenInvoice(key);
          return { result: "paid", invoice: open.id };
        } catch (err) {
          const a = await getAccount(key);
          await markPaymentFailed(a, { code: "card_declined", message: err.message }, now);
          await saveAccount(a);
          await emit("invoice.payment_failed", a, { retry: true, attempt: a.attempt_count });
          return { result: a.status, failure: a.last_failure };
        }
      }
    }

    if (trialDue) {
      if (acc.plan_kind === "platform" && !acc.default_payment_method_id) {
        acc.status = "trial_expired";
        acc.terminated_at = now;
        await saveAccount(acc);
        await emit("customer.subscription.trial_expired", acc, {});
        return { result: "trial_expired" };
      }
      await emit("customer.subscription.trial_will_end", acc, {});
    }

    const start = periodDue ? acc.current_period_end : now;
    const end = core.addPeriod(start, acc.pause?.active ? "monthly" : acc.interval);
    const priorStart = acc.current_period_start; const priorEnd = acc.current_period_end;
    acc.current_period_start = start; acc.current_period_end = end;
    const res = await bill(acc, {
      type: acc.plan_kind === "saas" ? "saas" : "subscription",
      description: acc.pause?.active ? "Account pause" : `${acc.plan_kind === "saas" ? acc.plan_name : core.getPlan(acc.plan_id)?.name} subscription`,
      lines: renewalLines(acc, now), now,
    });

    if (res.ok) {
      acc.status = acc.pause?.active ? "paused" : "active";
      acc.trial_end = null; acc.attempt_count = 0; acc.next_retry_at = null; acc.last_failure = null; acc.past_due_since = null;
      await saveAccount(acc);
      return { result: "paid", invoice: res.invoice.id };
    }

    // Failed: keep the *unpaid* period dates, move to dunning.
    acc.current_period_start = priorStart; acc.current_period_end = priorEnd;
    await markPaymentFailed(acc, res.failure, now);
    await saveAccount(acc);
    return { result: acc.status, failure: res.failure };
  }

  /** "Retry payment" button: pays the account's latest open invoice with the default card. */
  async function retryOpenInvoice(key) {
    const acc = await getAccount(key);
    if (!acc) throw precondition("No billing account.");
    const open = (await listInvoices(key)).find((i) => i.status === "open" && ["subscription", "saas"].includes(i.type));
    if (!open) throw precondition("There is no unpaid invoice.");
    const pm = await getPaymentMethod(acc.default_payment_method_id, key);
    if (!pm) throw precondition("Add a payment method first.");
    const out = await provider.charge({ customerId: acc.customer_id, paymentMethodId: pm.provider_id, behavior: pm.behavior, amount: open.total_cents, currency: "usd", description: open.description, transferTo: await saasDestination(acc) });
    const now = clock();
    if (!out.ok) {
      await col("BillingInvoice").doc(open.id).set({ ...strip(open), attempt_count: (open.attempt_count || 1) + 1, failure_code: out.failure_code, failure_message: out.failure_message });
      throw new BillingError("failed-precondition", out.failure_message);
    }
    await col("BillingInvoice").doc(open.id).set({ ...strip(open), status: "paid", paid_at: iso(now), provider_charge_id: out.id, payment_method: { brand: pm.brand, last4: pm.last4 }, failure_code: null, failure_message: null });
    if (["past_due", "unpaid"].includes(acc.status)) {
      // Paid up: access comes back immediately (GHL auto-resumes a SaaS client once payment succeeds).
      acc.status = acc.pause?.active ? "paused" : "active";
      Object.assign(acc, { attempt_count: 0, next_retry_at: null, last_failure: null, past_due_since: null, terminated_at: null, deletion_reminders_sent: [] });
      if (acc.current_period_end <= now) {
        acc.current_period_start = now; acc.current_period_end = core.addPeriod(now, acc.pause?.active ? "monthly" : acc.interval);
      }
      await saveAccount(acc);
    }
    await emit("invoice.paid", acc, { invoice: open.id, retried: true });
    return { ok: true };
  }

  async function tick(now = clock()) {
    const out = { checked: 0, results: [] };
    for (const status of ["active", "trialing", "past_due", "paused"]) {
      const snap = await col("BillingAccount").where("status", "==", status).limit(500).get();
      for (const d of snap.docs) {
        out.checked++;
        const r = await renew(d.id, now).catch((e) => ({ error: e.message }));
        if (r && !r.skipped) out.results.push({ key: d.id, ...r });
        // Time alone can lock an account (end of the 21-day grace period) without any write: re-mirror daily.
        await syncBillingLock(d.id).catch((e) => console.warn(`[billing] lock sync ${d.id}:`, e.message));
      }
    }
    return out;
  }

  /**
   * Mirrors "this account is locked by billing" onto the Agency / SubAccount doc as `billing_locked`, which
   * firestore.rules reads to refuse CRM data while locked (the UI lock screen alone can be bypassed).
   * Only a restricted account (cancelled, unpaid, past the grace period, paused, suspended) is locked;
   * one still setting up its trial is not. Writes only when the value changes.
   */
  async function syncBillingLock(key) {
    const acc = await getAccount(key);
    if (!acc) return null;
    if (String(key).startsWith("agency_")) {
      const agencyId = acc.agency_id || String(key).slice("agency_".length);
      const ref = col("Agency").doc(agencyId);
      const ag = await ref.get();
      if (!ag.exists) return null;
      const locked = (await agencyAccess(agencyId, acc)).state === "restricted";
      if (Boolean(ag.data().billing_locked) !== locked) await ref.set({ billing_locked: locked, billing_locked_at: locked ? iso(clock()) : null }, { merge: true });
      return locked;
    }
    if (String(key).startsWith("sub_")) {
      const accountId = String(key).slice("sub_".length);
      const ref = col("SubAccount").doc(accountId);
      const sub = await ref.get();
      if (!sub.exists || !sub.data().agency_id) return null;
      let locked = false;
      if (acc.plan_kind === "saas") {
        const agencyAcc = await agencyAccess(sub.data().agency_id);
        const sp = acc.saas_plan_id ? await col("SaasPlan").doc(acc.saas_plan_id).get() : null;
        locked = core.subAccountAccess(agencyAcc, acc, sp?.exists ? sp.data() : { features: {} }, await saasSettings(sub.data().agency_id)).state === "restricted";
      }
      if (Boolean(sub.data().billing_locked) !== locked) await ref.set({ billing_locked: locked, billing_locked_at: locked ? iso(clock()) : null }, { merge: true });
      return locked;
    }
    return null;
  }

  // -------------------------------------------------------------- wallet ----
  async function walletTx(key, deltaMicros, { type, description, category = null, ref = null, extra = {} }) {
    const accRef = col("BillingAccount").doc(key);
    const out = await db.runTransaction(async (tx) => {
      const snap = await tx.get(accRef);
      if (!snap.exists) throw precondition("Billing account not found.");
      const acc = snap.data();
      const balance = (acc.wallet?.balance_micros || 0) + deltaMicros;
      tx.set(accRef, { ...acc, wallet: { ...acc.wallet, balance_micros: balance }, updated_at: iso(clock()) });
      tx.set(col("WalletTransaction").doc(), {
        account_key: key, agency_id: acc.agency_id || null, type, description, category, ref,
        amount_micros: deltaMicros, balance_after_micros: balance, created_at: iso(clock()), ...extra,
      });
      return { balance, acc };
    });
    return out;
  }

  async function topUp(key, { amountCents, paymentMethodId = null, auto = false }) {
    const acc = await ensureAccount(key);
    const amount = Math.round(Number(amountCents));
    if (!(amount >= 500 && amount <= 500000)) throw bad("Top-up must be between $5 and $5,000.");
    const res = await bill(acc, {
      type: "wallet_topup",
      description: auto ? "Wallet auto-recharge" : "Wallet top-up",
      lines: [{ description: auto ? "Wallet auto-recharge" : "Wallet top-up", amount_cents: amount }],
      pmId: paymentMethodId,
    });
    await saveAccount(acc);
    if (!res.ok) { await voidInvoice(res.invoice); throw new BillingError("failed-precondition", res.failure.message); }
    const { balance } = await walletTx(key, core.centsToMicros(amount), {
      type: auto ? "auto_recharge" : "topup", description: auto ? "Auto-recharge" : "Manual top-up", ref: res.invoice.id,
    });
    return { ok: true, balance_micros: balance, invoice: res.invoice };
  }

  async function setAutoRecharge(key, { enabled, threshold_cents, amount_cents }) {
    const acc = await ensureAccount(key);
    const t = Math.round(Number(threshold_cents)); const a = Math.round(Number(amount_cents));
    if (enabled) {
      if (!(a >= 1000 && a <= 500000)) throw bad("Recharge amount must be between $10 and $5,000.");
      if (!(t >= 500 && t <= a)) throw bad("Recharge threshold must be at least $5 and not above the recharge amount.");
      if (!acc.default_payment_method_id) throw precondition("Add a payment method to enable auto-recharge.");
    }
    acc.wallet.auto_recharge = {
      enabled: Boolean(enabled),
      threshold_cents: Number.isFinite(t) ? t : 1000,
      amount_cents: Number.isFinite(a) ? a : 2500,
    };
    await saveAccount(acc);
    return { ok: true, wallet: walletView(acc) };
  }

  async function setWalletOptions(key, { block_on_empty }) {
    const acc = await ensureAccount(key);
    if (typeof block_on_empty === "boolean") acc.wallet.block_on_empty = block_on_empty;
    await saveAccount(acc);
    return { ok: true, wallet: walletView(acc) };
  }

  async function adjustWallet(key, { amountMicros, description }) {
    await ensureAccount(key);
    const { balance } = await walletTx(key, Math.round(amountMicros), { type: "adjustment", description: description || "Manual adjustment" });
    return { ok: true, balance_micros: balance };
  }

  async function maybeAutoRecharge(key) {
    const acc = await getAccount(key);
    const ar = acc?.wallet?.auto_recharge;
    if (!ar?.enabled) return null;
    if (acc.wallet.balance_micros >= core.centsToMicros(ar.threshold_cents)) return null;
    const now = clock();
    if (ar.last_failed_at && now - ar.last_failed_at < 10 * 60 * 1000) return null; // back off after a failure
    try {
      await topUp(key, { amountCents: ar.amount_cents, auto: true });
      return { recharged: true };
    } catch (err) {
      const fresh = await getAccount(key);
      fresh.wallet.auto_recharge = { ...fresh.wallet.auto_recharge, last_failed_at: now, last_error: err.message };
      await saveAccount(fresh);
      await emit("wallet.auto_recharge_failed", fresh, { error: err.message });
      return { recharged: false, error: err.message };
    }
  }

  // --------------------------------------------------------------- usage ----
  async function payerFor(accountId) {
    const sub = await col("SubAccount").doc(accountId).get();
    const agencyId = sub.exists ? sub.data().agency_id || null : null;
    if (!agencyId) return null;
    const agency = await ensureAccount(agencyKey(agencyId));
    let rebill = Boolean(agency.rebilling?.enabled);
    let markupPercent = Number(agency.rebilling?.markup_percent) || 0;
    // A SaaS client follows its plan's own rebilling setting (SaaS Configurator > plan > Rebilling), if set.
    const subBilling = await getAccount(subKey(accountId));
    if (subBilling?.plan_kind === "saas" && subBilling.saas_plan_id) {
      const sp = await col("SaasPlan").doc(subBilling.saas_plan_id).get();
      const r = sp.exists ? sp.data().rebilling : null;
      if (r && typeof r.enabled === "boolean") { rebill = r.enabled; markupPercent = Number(r.markup_percent) || 0; }
    }
    return { agencyId, agency, rebill, markupPercent, payKey: rebill ? subKey(accountId) : agencyKey(agencyId) };
  }

  /** Throws a BillingError when the wallet that would pay is empty AND the account asked to pause sends. */
  /**
   * GoHighLevel wallet rules: sending stops at $0, and - when auto-recharge is on - also once the
   * balance drops below half of the recharge threshold (e.g. threshold $10 -> must stay above $5).
   * An auto-recharge is attempted first. Only applies to wallets that pause sending (block_on_empty).
   */
  async function walletBlocked(key) {
    let acc = await getAccount(key);
    if (!acc?.wallet?.block_on_empty) return false;
    const floor = (a) => {
      const ar = a.wallet.auto_recharge;
      return ar?.enabled ? Math.round(core.centsToMicros(ar.threshold_cents) / 2) : 0;
    };
    const low = (a) => (a.wallet.balance_micros || 0) <= 0 || (a.wallet.balance_micros || 0) < floor(a);
    if (!low(acc)) return false;
    if (acc.wallet.auto_recharge?.enabled) {
      await maybeAutoRecharge(key);
      acc = await getAccount(key);
    }
    return low(acc);
  }

  /** Agency billing access, including a platform-admin suspension of the Agency itself. */
  async function agencyAccess(agencyId, account = null) {
    const acc = account || (await ensureAccount(agencyKey(agencyId)));
    const ag = await col("Agency").doc(agencyId).get();
    const platformSuspended = ag.exists && ag.data().status === "suspended";
    return core.accessFor(acc, clock(), { platformSuspended });
  }

  /**
   * Throws a BillingError when sending must be paused (locked agency / client, or empty wallet).
   * `wallet: false` checks the lock only - for sends that never touch the wallet (a connected Gmail / Outlook mailbox).
   */
  async function assertCanSend(accountId, { wallet = true } = {}) {
    const payer = await payerFor(accountId);
    if (!payer) return;
    const access = await agencyAccess(payer.agencyId, payer.agency);
    if (access.state === "restricted" || access.state === "setup_required") {
      throw precondition("Your agency subscription is inactive, so sending is paused. Reactivate it in Settings → Billing.");
    }
    const subAcc = await getAccount(subKey(accountId));
    if (subAcc?.plan_kind === "saas") {
      const sp = subAcc.saas_plan_id ? await col("SaasPlan").doc(subAcc.saas_plan_id).get() : null;
      const sa = core.subAccountAccess(access, subAcc, sp?.exists ? sp.data() : { features: {} }, await saasSettings(payer.agencyId));
      if (sa.state === "restricted") throw precondition("This account's subscription is inactive, so sending is paused. Contact your agency.");
    }
    if (!wallet) return;
    if (await walletBlocked(agencyKey(payer.agencyId))) {
      throw new BillingError("resource-exhausted", "Your agency wallet balance is too low, so sending is paused. Add funds in Settings → Billing → Wallet.");
    }
    if (payer.rebill) {
      await ensureAccount(subKey(accountId));
      if (await walletBlocked(subKey(accountId))) {
        throw new BillingError("resource-exhausted", "Wallet balance is too low, so sending is paused. Add funds in Settings → Billing → Wallet.");
      }
    }
  }

  /**
   * Records one billable event. Idempotent per `ref` (e.g. Twilio MessageSid).
   * Rebilling ON  -> sub-account wallet pays base * (1 + markup); agency earns the markup.
   * Rebilling OFF -> agency wallet pays the base rate.
   */
  async function recordUsage({ accountId, category, units = 1, ref = null, meta = {} }) {
    if (!core.RATE_CARD[category]) throw bad(`Unknown usage category "${category}".`);
    const payer = await payerFor(accountId);
    if (!payer) return { skipped: "no_agency" };
    if (ref) {
      const dup = await col("WalletTransaction").where("ref", "==", `usage:${ref}`).limit(1).get();
      if (!dup.empty) return { skipped: "duplicate" };
    }
    const base = core.usageCost(category, units);
    if (base <= 0) return { skipped: "free" };
    const rate = core.RATE_CARD[category];
    const desc = `${rate.label}: ${units} ${rate.unit}${units === 1 ? "" : "s"}`;
    const aKey = agencyKey(payer.agencyId);

    // GoHighLevel model: the AGENCY wallet always pays the base rate. With rebilling on, the
    // sub-account's own wallet is ALSO charged (base x markup) and the agency keeps the difference.
    const agencyTx = await walletTx(aKey, -base, {
      type: "usage", category, ref: ref ? `usage:${ref}` : null, description: desc,
      extra: { sub_account_id: accountId, units, base_micros: base, rebilled: payer.rebill, ...meta },
    });
    let charged = base;
    let subBalance = null;
    if (payer.rebill) {
      charged = core.withMarkup(base, payer.markupPercent);
      await ensureAccount(subKey(accountId));
      const t = await walletTx(subKey(accountId), -charged, {
        type: "usage", category, ref: ref ? `usage:${ref}:client` : null, description: desc,
        extra: { sub_account_id: accountId, units, base_micros: base, ...meta },
      });
      subBalance = t.balance;
    }

    const period = core.periodKey(clock());
    const uref = col("BillingUsage").doc(`${aKey}_${period}`);
    await db.runTransaction(async (tx) => {
      const snap = await tx.get(uref);
      const u = snap.exists ? snap.data() : { agency_id: payer.agencyId, period, total_micros: 0, base_micros: 0, by_category: {}, by_account: {} };
      const cat = u.by_category[category] || { units: 0, cost_micros: 0 };
      cat.units += units; cat.cost_micros += charged;
      u.by_category[category] = cat;
      const acct = u.by_account[accountId] || { units: 0, cost_micros: 0, by_category: {} };
      acct.units += units; acct.cost_micros += charged;
      const ac = acct.by_category[category] || { units: 0, cost_micros: 0 };
      ac.units += units; ac.cost_micros += charged;
      acct.by_category[category] = ac;
      u.by_account[accountId] = acct;
      u.total_micros += charged; u.base_micros += base;
      tx.set(uref, u);
    });

    if (payer.rebill && charged > base) {
      const agencyRef = col("BillingAccount").doc(aKey);
      await db.runTransaction(async (tx) => {
        const s2 = await tx.get(agencyRef);
        const a2 = s2.data();
        tx.set(agencyRef, { ...a2, earnings_micros: (a2.earnings_micros || 0) + (charged - base) });
      });
    }
    const recharge = (await maybeAutoRecharge(aKey)) || (payer.rebill ? await maybeAutoRecharge(subKey(accountId)) : null);
    return {
      charged_micros: charged, base_micros: base, balance_micros: payer.rebill ? subBalance : agencyTx.balance,
      agency_balance_micros: agencyTx.balance, pay_key: payer.rebill ? subKey(accountId) : aKey, recharge,
    };
  }

  /** Workflow premium actions (webhooks...) need the add-on, then cost $0.01 per execution. */
  async function meterPremiumAction(accountId, ref = null) {
    const sub = await col("SubAccount").doc(accountId).get();
    const agencyId = sub.exists ? sub.data().agency_id : null;
    if (!agencyId) return { skipped: "no_agency" };
    const access = await agencyAccess(agencyId);
    if (access.state === "restricted" || access.state === "setup_required") throw precondition("Your agency subscription is inactive.");
    if (!access.features.workflow_premium) {
      throw new BillingError("permission-denied", "Premium workflow actions need the Workflow Premium Actions add-on (Agency → Add-Ons).");
    }
    return recordUsage({ accountId, category: "workflow_premium", units: 1, ref });
  }

  async function getUsage(agencyId, { periods = 6, accountId = null } = {}) {
    const out = [];
    const now = new Date(clock());
    for (let i = 0; i < periods; i++) {
      const d = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - i, 1));
      const key = core.periodKey(d.getTime());
      const snap = await col("BillingUsage").doc(`${agencyKey(agencyId)}_${key}`).get();
      let u = snap.exists ? snap.data() : { period: key, total_micros: 0, base_micros: 0, by_category: {}, by_account: {} };
      if (accountId) {
        const a = u.by_account?.[accountId] || { units: 0, cost_micros: 0, by_category: {} };
        u = { period: key, total_micros: a.cost_micros, base_micros: a.cost_micros, by_category: a.by_category || {}, by_account: {} };
      }
      out.push({ period: key, total_micros: u.total_micros || 0, base_micros: u.base_micros || 0, by_category: u.by_category || {}, by_account: u.by_account || {} });
    }
    return out;
  }


  // ------------------------------------------------- plan access & limits ----
  const LIMIT_LABEL = { sub_accounts: "sub-account", users: "team user" };

  async function countAgency(agencyId) {
    const subs = await col("SubAccount").where("agency_id", "==", agencyId).limit(5000).get();
    const users = await col("Users").where("agency_id", "==", agencyId).limit(5000).get();
    const live = users.docs.map((d) => d.data()).filter((u) => !["removed", "disabled", "rejected", "deleted"].includes(u.status));
    // A sub-account waiting out its 24-hour undo window no longer counts against the plan.
    const subCount = subs.docs.filter((d) => d.data().lifecycle_status !== "pending_deletion").length;
    return { sub_accounts: subCount, users: live.length };
  }

  /** Agency-level SaaS lifecycle settings (SaaS Configurator). */
  async function saasSettings(agencyId) {
    const acc = await getAccount(agencyKey(agencyId));
    return { ...core.DEFAULT_SAAS_SETTINGS, ...(acc?.saas_settings || {}) };
  }

  async function setSaasSettings(agencyId, input = {}) {
    const acc = await ensureAccount(agencyKey(agencyId));
    const next = { ...core.DEFAULT_SAAS_SETTINGS, ...(acc.saas_settings || {}) };
    if (typeof input.auto_pause === "boolean") next.auto_pause = input.auto_pause;
    if (typeof input.allow_self_cancel === "boolean") next.allow_self_cancel = input.allow_self_cancel;
    acc.saas_settings = next;
    await saveAccount(acc);
    await emit("saas.settings_updated", acc, next);
    return { ok: true, saas_settings: next };
  }

  /** Who a locked-out client should contact (GHL shows the agency's phone and email). */
  async function agencyContact(agencyId) {
    const ag = await col("Agency").doc(agencyId).get();
    const a = ag.exists ? ag.data() : {};
    const acc = await getAccount(agencyKey(agencyId));
    const bd = acc?.billing_details || {};
    return { name: a.name || bd.name || "", email: a.support_email || a.email || a.owner_email || bd.email || "", phone: a.phone || bd.phone || "" };
  }

  /** What may this agency (and optionally one of its sub-accounts) use right now? */
  async function getAccess({ agencyId, accountId = null, withUsage = false }) {
    const agency = await ensureAccount(agencyKey(agencyId));
    const agencyAcc = await agencyAccess(agencyId, agency);
    let result = agencyAcc;
    if (accountId) {
      const sub = await getAccount(subKey(accountId));
      let saasPlan = null;
      if (sub?.plan_kind === "saas" && sub.saas_plan_id) {
        const sp = await col("SaasPlan").doc(sub.saas_plan_id).get();
        saasPlan = sp.exists ? sp.data() : null;
      }
      result = core.subAccountAccess(agencyAcc, sub, saasPlan, await saasSettings(agencyId));
      result.agency_rebilling = Boolean(agency.rebilling?.enabled);
      const sa = await col("SubAccount").doc(accountId).get();
      const life = sa.exists ? sa.data().lifecycle_status || "active" : "active";
      result.account_lifecycle = life;
      if (life === "paused" || life === "pending_deletion") result.account_paused = true;
    }
    if (result.state !== "ok") result.agency_contact = await agencyContact(agencyId);
    if (result.account_paused && !result.agency_contact) result.agency_contact = await agencyContact(agencyId);
    if (withUsage) result = { ...result, usage: await countAgency(agencyId) };
    return result;
  }

  async function assertActiveAgency(agencyId) {
    const access = await agencyAccess(agencyId);
    if (access.state === "setup_required") throw precondition("Add a card to start your free trial first (Settings → Billing).");
    if (access.state === "restricted") throw precondition("Your subscription is inactive. Reactivate it in Settings → Billing to continue.");
    return access;
  }

  async function assertFeature(agencyId, feature, label) {
    const access = await assertActiveAgency(agencyId);
    if (!access.features[feature]) throw new BillingError("permission-denied", `${label || feature} is not included in your ${access.plan_name || "current"} plan. Upgrade in Settings → Billing.`);
  }

  /**
   * Server-side plan gate for one sub-account's module (memberships, app_marketplace, ai_agents, ...): the agency's
   * plan + add-ons, narrowed by a SaaS client's own plan, and refused while the account is locked or paused.
   */
  async function assertSubAccountModule(accountId, module, label) {
    const sub = await col("SubAccount").doc(accountId).get();
    const agencyId = sub.exists ? sub.data().agency_id || null : null;
    if (!agencyId) return null; // not linked to an agency (platform-only test data): nothing to gate
    const access = await getAccess({ agencyId, accountId });
    if (access.state === "setup_required" || access.state === "restricted" || access.account_paused) {
      throw precondition("This account's subscription is inactive. Reactivate it in Settings → Billing to continue.");
    }
    if (!access.modules?.[module]) {
      throw new BillingError("permission-denied", `${label || module} is not included in this account's plan. Upgrade in Settings → Billing.`);
    }
    return access;
  }

  async function assertWithinLimit(agencyId, key, delta = 1) {
    const access = await assertActiveAgency(agencyId);
    const limit = access.limits[key];
    if (limit === undefined || limit === -1) return access;
    const used = (await countAgency(agencyId))[key] || 0;
    if (used + delta > limit) {
      throw new BillingError("resource-exhausted", `Your ${access.plan_name} plan includes ${limit} ${LIMIT_LABEL[key] || key}${limit === 1 ? "" : "s"}. Upgrade your plan in Settings → Billing to add more.`);
    }
    return access;
  }

  const PROTECTED_SUB_FIELDS = ["id", "agency_id", "saas_plan_id", "plan_kind", "created_via", "created_date", "created_by"];

  /** A new sub-account starts with the Cold / Warm / Hot pipelines. Never blocks creating the sub-account. */
  async function seedPipelines(accountId, agencyId) {
    try {
      await ensureDefaultPipelines(db, accountId, agencyId, { now: iso(clock()) });
    } catch (err) {
      console.warn("[billing] could not create the default pipelines for", accountId, err?.message || err);
    }
  }

  /** The only way an agency owner creates a sub-account: plan limit + active subscription enforced server-side. */
  async function createSubAccount(agencyId, data, { createdBy = null, skipLimits = false } = {}) {
    const name = String(data?.name || "").trim();
    if (!name) throw bad("Sub-account name is required.");
    const access = skipLimits ? null : await assertWithinLimit(agencyId, "sub_accounts");
    const doc = {};
    for (const [k, v] of Object.entries(data || {})) {
      if (PROTECTED_SUB_FIELDS.includes(k) || k.startsWith("_") || v === undefined) continue;
      if (k === "owner_uid" && v !== createdBy) continue; // may only name yourself
      doc[k] = v;
    }
    Object.assign(doc, { name, agency_id: agencyId, created_date: iso(clock()), created_by: createdBy });
    const ref = col("SubAccount").doc();
    const limit = access?.limits?.sub_accounts;
    if (limit !== undefined && limit !== -1) {
      // Count and create in one transaction (both writers touch the agency's lock doc, so Firestore serialises
      // them): two parallel creates can't both squeeze in under the plan limit.
      const lockRef = col("SubAccountCreateLock").doc(agencyId);
      await db.runTransaction(async (tx) => {
        await tx.get(lockRef);
        const subs = await tx.get(col("SubAccount").where("agency_id", "==", agencyId).limit(5000));
        const used = subs.docs.filter((d) => d.data().lifecycle_status !== "pending_deletion").length;
        if (used + 1 > limit) {
          throw new BillingError("resource-exhausted", `Your ${access.plan_name} plan includes ${limit} ${LIMIT_LABEL.sub_accounts || "sub-account"}${limit === 1 ? "" : "s"}. Upgrade your plan in Settings → Billing to add more.`);
        }
        tx.set(ref, doc);
        tx.set(lockRef, { agency_id: agencyId, updated_at: iso(clock()) });
      });
    } else {
      await ref.set(doc);
    }
    await seedPipelines(ref.id, agencyId);
    await emit("sub_account.created", { id: agencyKey(agencyId), agency_id: agencyId }, { sub_account: ref.id });
    return { id: ref.id, ...doc };
  }

  // ---------------------------------------------------------- read models ----
  const walletView = (acc) => ({
    balance_micros: acc.wallet?.balance_micros || 0,
    auto_recharge: acc.wallet?.auto_recharge || { enabled: false, threshold_cents: 1000, amount_cents: 2500 },
    block_on_empty: Boolean(acc.wallet?.block_on_empty),
  });

  function summarize(acc) {
    const now = clock();
    const plan = acc.plan_kind === "saas" ? null : core.getPlan(acc.plan_id);
    return {
      key: acc.id, scope: acc.scope, agency_id: acc.agency_id, customer_id: acc.customer_id,
      status: acc.status, plan_kind: acc.plan_kind, plan_id: acc.plan_id, plan_name: plan?.name || acc.plan_name || null,
      interval: acc.interval, price_cents: core.accountBasePrice(acc), addons_cents: addonsCents(acc),
      trial_end: acc.trial_end ? iso(acc.trial_end) : null,
      current_period_start: acc.current_period_start ? iso(acc.current_period_start) : null,
      current_period_end: acc.current_period_end ? iso(acc.current_period_end) : null,
      cancel_at_period_end: Boolean(acc.cancel_at_period_end),
      addons: Object.keys(acc.addons || {}),
      credit_cents: acc.credit_cents || 0,
      default_payment_method_id: acc.default_payment_method_id || null,
      attempt_count: acc.attempt_count || 0,
      next_retry_at: acc.next_retry_at ? iso(acc.next_retry_at) : null,
      last_failure: acc.last_failure || null,
      billing_details: acc.billing_details || {},
      wallet: walletView(acc),
      rebilling: acc.rebilling || { enabled: false, markup_percent: 0 },
      earnings_micros: acc.earnings_micros || 0,
      stripe_connect: acc.stripe_connect || { connected: false },
      entitlements: core.entitlementsFor(acc, now),
      past_due_since: acc.past_due_since ? iso(acc.past_due_since) : null,
      pause: acc.pause ? { active: Boolean(acc.pause.active), since: acc.pause.since ? iso(acc.pause.since) : null, resume_plan_id: acc.pause.resume_plan_id || null } : null,
      pause_price_cents: core.PAUSE_PRICE_CENTS,
      saas_settings: acc.scope === "agency" ? { ...core.DEFAULT_SAAS_SETTINGS, ...(acc.saas_settings || {}) } : undefined,
      created_at: acc.created_at,
    };
  }

  async function listInvoices(key) {
    const snap = await col("BillingInvoice").where("account_key", "==", key).limit(300).get();
    return snap.docs.map((d) => ({ id: d.id, ...d.data() })).sort((a, b) => (a.created_at < b.created_at ? 1 : -1));
  }

  async function listWalletTransactions(key, limit = 200) {
    const snap = await col("WalletTransaction").where("account_key", "==", key).limit(1000).get();
    return snap.docs.map((d) => ({ id: d.id, ...d.data() })).sort((a, b) => (a.created_at < b.created_at ? 1 : -1)).slice(0, limit);
  }

  async function listEvents(agencyId, limit = 30) {
    const snap = await col("BillingEvent").where("agency_id", "==", agencyId).limit(500).get();
    return snap.docs.map((d) => ({ id: d.id, ...d.data() })).sort((a, b) => (a.created_at < b.created_at ? 1 : -1)).slice(0, limit);
  }

  async function getOverview(key) {
    const acc = await ensureAccount(key);
    const [methods, invoices] = await Promise.all([listPaymentMethods(key), listInvoices(key)]);
    return { account: summarize(acc), payment_methods: methods, invoices: invoices.slice(0, 50) };
  }

  async function updateBillingDetails(key, details) {
    const acc = await ensureAccount(key);
    const s = (v, n = 200) => String(v ?? "").trim().slice(0, n);
    const email = s(details.email);
    if (email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) throw bad("Enter a valid billing email.");
    acc.billing_details = {
      name: s(details.name), email, phone: s(details.phone, 40), tax_id: s(details.tax_id, 40),
      address: {
        line1: s(details.address?.line1), city: s(details.address?.city, 80), state: s(details.address?.state, 80),
        postal_code: s(details.address?.postal_code, 20), country: s(details.address?.country, 2).toUpperCase(),
      },
    };
    await saveAccount(acc);
    return { ok: true, billing_details: acc.billing_details };
  }

  async function setRebilling(key, { enabled, markup_percent }) {
    const acc = await ensureAccount(key);
    if (acc.scope !== "agency") throw precondition("Rebilling is configured at the agency level.");
    const ent = core.accessFor(acc, clock());
    if (enabled && !ent.features.rebilling) throw precondition("Rebilling is not included in your plan. Upgrade to Unlimited or Agency Pro.");
    const m = Number(markup_percent) || 0;
    if (!(m >= 0 && m <= 1000)) throw bad("Markup must be between 0% and 1000%.");
    // GoHighLevel: rebilling at cost is on Unlimited; rebilling WITH markup is Agency Pro only.
    if (m > 0 && !ent.features.rebilling_markup) throw precondition("Rebilling with a markup requires the Agency Pro plan. On your plan you can rebill at cost (0% markup).");
    acc.rebilling = { enabled: Boolean(enabled), markup_percent: m };
    await saveAccount(acc);
    await emit("rebilling.updated", acc, acc.rebilling);
    return { ok: true, rebilling: acc.rebilling };
  }

  // ---------------------------------------------------- Stripe "Connect" ----
  async function connectStripe(key, { businessName } = {}) {
    const acc = await ensureAccount(key);
    const created = await provider.createConnectAccount({ email: acc.billing_details?.email, businessName });
    acc.stripe_connect = {
      connected: true, account_id: created.id, charges_enabled: created.charges_enabled,
      payouts_enabled: created.payouts_enabled, livemode: false, business_name: businessName || acc.billing_details?.name || "",
      connected_at: iso(clock()),
    };
    await saveAccount(acc);
    await emit("account.application.authorized", acc, { account: created.id });
    return { ok: true, stripe_connect: acc.stripe_connect };
  }

  /** Live Stripe Connect OAuth finished (payments callback): store the agency's connected Standard account. */
  async function completeStripeConnect(key, info = {}) {
    const acc = await ensureAccount(key);
    acc.stripe_connect = {
      connected: true, account_id: info.account_id, charges_enabled: Boolean(info.charges_enabled), payouts_enabled: Boolean(info.payouts_enabled),
      livemode: Boolean(info.livemode), business_name: info.business_name || acc.billing_details?.name || "", connected_at: iso(clock()), connected_by: info.connected_by || null,
    };
    await saveAccount(acc);
    await emit("account.application.authorized", acc, { account: info.account_id });
    return { ok: true, stripe_connect: acc.stripe_connect };
  }

  async function disconnectStripe(key) {
    const acc = await ensureAccount(key);
    acc.stripe_connect = { connected: false };
    await saveAccount(acc);
    await emit("account.application.deauthorized", acc, {});
    return { ok: true };
  }

  // -------------------------------------------------------------- SaaS ------
  const saasPlans = () => col("SaasPlan");

  function cleanSaasPlan(input, agencyId) {
    const s = (v, n) => String(v ?? "").trim().slice(0, n);
    const name = s(input.name, 80);
    if (!name) throw bad("Plan name is required.");
    const money = (v, label) => {
      const n = Math.round(Number(v));
      if (!(n >= 0 && n <= 10000000)) throw bad(`${label} is invalid.`);
      return n;
    };
    const monthly = money(input.price_monthly_cents, "Monthly price");
    const yearly = money(input.price_yearly_cents ?? monthly * (12 - core.YEARLY_DISCOUNT_MONTHS), "Yearly price");
    const trial = Math.round(Number(input.trial_days || 0));
    if (!(trial >= 0 && trial <= 90)) throw bad("Trial days must be between 0 and 90.");
    const features = {};
    for (const f of core.SAAS_FEATURES) features[f] = input.features ? Boolean(input.features[f]) : true;
    const markup = Number(input.rebilling?.markup_percent ?? 0);
    if (!(markup >= 0 && markup <= 1000)) throw bad("Markup must be between 0% and 1000%.");
    return {
      agency_id: agencyId, name, description: s(input.description, 400),
      price_monthly_cents: monthly, price_yearly_cents: yearly, trial_days: trial,
      setup_fee_cents: money(input.setup_fee_cents ?? 0, "Setup fee"),
      features, limits: { contacts: Number(input.limits?.contacts ?? -1), users: Number(input.limits?.users ?? -1) },
      rebilling: { enabled: Boolean(input.rebilling?.enabled), markup_percent: markup },
      is_active: input.is_active !== false,
    };
  }

  async function listSaasPlans(agencyId) {
    const snap = await saasPlans().where("agency_id", "==", agencyId).limit(200).get();
    return snap.docs.map((d) => ({ id: d.id, ...d.data() })).sort((a, b) => (a.created_at < b.created_at ? -1 : 1));
  }

  async function saveSaasPlan(agencyId, input, planId = null) {
    const agency = await ensureAccount(agencyKey(agencyId));
    if (!core.entitlementsFor(agency, clock()).features.saas_mode) {
      throw precondition("SaaS mode requires the Agency Pro plan. Upgrade in Settings → Billing.");
    }
    if (!agency.stripe_connect?.connected) throw precondition("Connect your Stripe account (Settings → Stripe) before creating SaaS plans.");
    const clean = cleanSaasPlan(input, agencyId);
    if (planId) {
      const snap = await saasPlans().doc(planId).get();
      if (!snap.exists || snap.data().agency_id !== agencyId) throw bad("Plan not found.");
      await saasPlans().doc(planId).set({ ...snap.data(), ...clean, updated_at: iso(clock()) });
      return { id: planId, ...snap.data(), ...clean };
    }
    const doc = { ...clean, created_at: iso(clock()) };
    const ref = await saasPlans().add(doc);
    return { id: ref.id, ...doc };
  }

  async function deleteSaasPlan(agencyId, planId) {
    const snap = await saasPlans().doc(planId).get();
    if (!snap.exists || snap.data().agency_id !== agencyId) throw bad("Plan not found.");
    const used = await col("SaasSubscription").where("saas_plan_id", "==", planId).limit(1).get();
    if (!used.empty) throw precondition("This plan has subscribers. Deactivate it instead of deleting it.");
    await saasPlans().doc(planId).delete();
    return { ok: true };
  }

  /** Creates (or re-uses) the sub-account, stores the card, subscribes it. Agency-owned revenue. */
  async function createSaasClient(agencyId, { planId, interval = "monthly", client, card, subAccountId = null, createdBy = null }) {
    const agency = await ensureAccount(agencyKey(agencyId));
    if (!core.entitlementsFor(agency, clock()).features.saas_mode) throw precondition("SaaS mode requires the Agency Pro plan.");
    if (!agency.stripe_connect?.connected) throw precondition("Connect Stripe before onboarding SaaS clients.");
    const plan = (await saasPlans().doc(planId).get());
    if (!plan.exists || plan.data().agency_id !== agencyId || !plan.data().is_active) throw bad("That SaaS plan is not available.");
    const p = { id: planId, ...plan.data() };
    if (!["monthly", "yearly"].includes(interval)) throw bad("Interval must be monthly or yearly.");

    let accountId = subAccountId;
    if (!accountId) {
      await assertWithinLimit(agencyId, "sub_accounts");
      const email = String(client?.email || "").trim().toLowerCase();
      if (!client?.name?.trim()) throw bad("Business name is required.");
      if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) throw bad("A valid client email is required.");
      const ref = await col("SubAccount").add({
        name: client.name.trim(), email, owner_email: email,
        first_name: String(client.first_name || "").trim(), last_name: String(client.last_name || "").trim(),
        phone: String(client.phone || "").trim(), agency_id: agencyId, status: p.trial_days > 0 ? "trial" : "active",
        plan: "pro", saas_plan_id: planId, created_via: "saas", created_date: iso(clock()),
        // Who onboarded the client (the new-sub-account notification leaves them out, lib/notifyEvents.js).
        ...(createdBy ? { created_by: String(createdBy) } : {}),
      });
      accountId = ref.id;
      await seedPipelines(accountId, agencyId);
    } else {
      const s = await col("SubAccount").doc(accountId).get();
      if (!s.exists || s.data().agency_id !== agencyId) throw bad("Sub-account not found.");
    }
    const key = subKey(accountId);
    const acc = await ensureAccount(key);
    if (["active", "trialing", "past_due"].includes(acc.status)) throw precondition("This sub-account already has a subscription.");
    if (card) await addPaymentMethod(key, card, { makeDefault: true });
    const fresh = await getAccount(key);
    if (!fresh.default_payment_method_id && (p.trial_days === 0 || p.setup_fee_cents > 0)) throw precondition("A payment method is required.");

    const now = clock();
    const price = interval === "yearly" ? p.price_yearly_cents : p.price_monthly_cents;
    Object.assign(fresh, {
      plan_kind: "saas", plan_id: planId, plan_name: p.name, saas_plan_id: planId, price_cents: price, interval,
      cancel_at_period_end: false, attempt_count: 0, next_retry_at: null, canceled_at: null,
    });
    let invoice = null;
    if (p.trial_days > 0) {
      // GHL: the one-time setup fee is charged at sign-up even when the plan starts with a free trial.
      if (p.setup_fee_cents > 0) {
        const res = await bill(fresh, { type: "saas", description: `${p.name} setup fee`, lines: [{ description: "One-time setup fee", amount_cents: p.setup_fee_cents }], now });
        if (!res.ok) { await voidInvoice(res.invoice); await saveAccount(fresh); throw new BillingError("failed-precondition", res.failure.message); }
        invoice = res.invoice;
      }
      fresh.status = "trialing"; fresh.trial_end = now + p.trial_days * core.DAY;
      fresh.current_period_start = now; fresh.current_period_end = fresh.trial_end;
    } else {
      fresh.current_period_start = now; fresh.current_period_end = core.addPeriod(now, interval);
      const lines = [{ description: `${p.name} (${interval})`, amount_cents: price }];
      if (p.setup_fee_cents > 0) lines.push({ description: "One-time setup fee", amount_cents: p.setup_fee_cents });
      const res = await bill(fresh, { type: "saas", description: `${p.name} subscription`, lines, now });
      if (!res.ok) { await voidInvoice(res.invoice); await saveAccount(fresh); throw new BillingError("failed-precondition", res.failure.message); }
      invoice = res.invoice;
      fresh.status = "active"; fresh.trial_end = null;
    }
    await saveAccount(fresh);
    const subRef = await col("SaasSubscription").add({
      agency_id: agencyId, sub_account_id: accountId, saas_plan_id: planId, plan_name: p.name, interval,
      price_cents: price, status: fresh.status, created_at: iso(now),
    });
    await emit("customer.subscription.created", fresh, { saas_plan: planId, interval });
    return { ok: true, sub_account_id: accountId, subscription_id: subRef.id, invoice };
  }

  async function listSaasSubscriptions(agencyId) {
    const snap = await col("SaasSubscription").where("agency_id", "==", agencyId).limit(1000).get();
    const rows = [];
    for (const d of snap.docs) {
      const s = { id: d.id, ...d.data() };
      const acc = await getAccount(subKey(s.sub_account_id));
      const sa = await col("SubAccount").doc(s.sub_account_id).get();
      rows.push({
        ...s,
        status: acc?.status || s.status,
        sub_account_name: sa.exists ? sa.data().name : "(deleted)",
        sub_account_email: sa.exists ? sa.data().email || "" : "",
        cancel_at_period_end: Boolean(acc?.cancel_at_period_end),
        current_period_end: acc?.current_period_end ? iso(acc.current_period_end) : null,
        wallet_micros: acc?.wallet?.balance_micros || 0,
        card: null,
      });
    }
    return rows.sort((a, b) => (a.created_at < b.created_at ? 1 : -1));
  }

  async function saasStats(agencyId, subs) {
    const live = subs.filter((s) => ["active", "past_due"].includes(s.status));
    const mrr = live.reduce((t, s) => t + (s.interval === "yearly" ? Math.round(s.price_cents / 12) : s.price_cents), 0);
    const inv = await col("BillingInvoice").where("agency_id", "==", agencyId).limit(2000).get();
    const revenue = inv.docs.map((d) => d.data()).filter((i) => i.type === "saas" && i.status === "paid").reduce((t, i) => t + i.total_cents, 0);
    const agency = await ensureAccount(agencyKey(agencyId));
    return {
      mrr_cents: mrr, arr_cents: mrr * 12, active: live.length,
      trialing: subs.filter((s) => s.status === "trialing").length,
      churned: subs.filter((s) => ["canceled", "unpaid"].includes(s.status)).length,
      past_due: subs.filter((s) => s.status === "past_due").length,
      revenue_cents: revenue, rebilling_earnings_micros: agency.earnings_micros || 0,
    };
  }

  async function syncSaasSubscriptionStatus(accountId) {
    const acc = await getAccount(subKey(accountId));
    const snap = await col("SaasSubscription").where("sub_account_id", "==", accountId).limit(5).get();
    for (const d of snap.docs) await col("SaasSubscription").doc(d.id).set({ ...d.data(), status: acc?.status || d.data().status });
  }

  /**
   * A locked SaaS client's admin pays from the lock screen (GHL: Account Admins can update the
   * card and reactivate). past_due/unpaid -> pays the open invoice; canceled -> new period.
   */
  async function reactivateSaasClient(accountId) {
    const key = subKey(accountId);
    const acc = await getAccount(key);
    if (!acc || acc.plan_kind !== "saas") throw precondition("This account has no subscription to reactivate.");
    if (["past_due", "unpaid"].includes(acc.status)) {
      await retryOpenInvoice(key);
    } else if (["canceled", "expired"].includes(acc.status)) {
      const now = clock();
      Object.assign(acc, { current_period_start: now, current_period_end: core.addPeriod(now, acc.interval) });
      const res = await bill(acc, { type: "saas", description: `${acc.plan_name || "Plan"} subscription (reactivated)`, lines: [{ description: `${acc.plan_name || "Plan"} (${acc.interval})`, amount_cents: core.accountBasePrice(acc) }], now });
      if (!res.ok) { await voidInvoice(res.invoice); throw new BillingError("failed-precondition", res.failure.message || "Payment failed."); }
      acc.status = "active";
      clearLockState(acc);
      await saveAccount(acc);
      await emit("customer.subscription.resumed", acc, { saas: true });
    } else if (acc.status === "active" && acc.cancel_at_period_end) {
      acc.cancel_at_period_end = false;
      await saveAccount(acc);
    } else {
      throw precondition("This subscription is already active.");
    }
    await syncSaasSubscriptionStatus(accountId);
    return { ok: true, account: summarize(await getAccount(key)) };
  }

  /** Client self-cancel - only when the agency allowed it in the SaaS Configurator (off by default in GHL). */
  async function selfCancelSaasClient(accountId) {
    const acc = await getAccount(subKey(accountId));
    if (!acc || acc.plan_kind !== "saas") throw precondition("This account has no subscription.");
    if (!(await saasSettings(acc.agency_id)).allow_self_cancel) throw new BillingError("permission-denied", "Contact your agency to change or cancel your subscription.");
    const r = await cancelSubscription(subKey(accountId), { immediately: false, reason: "client_self_cancel" });
    await syncSaasSubscriptionStatus(accountId);
    return r;
  }

  async function saasSubscriptionAction(agencyId, subscriptionId, action) {
    const snap = await col("SaasSubscription").doc(subscriptionId).get();
    if (!snap.exists || snap.data().agency_id !== agencyId) throw bad("Subscription not found.");
    const key = subKey(snap.data().sub_account_id);
    let r;
    if (action === "cancel") r = await cancelSubscription(key, { immediately: false });
    else if (action === "cancel_now") r = await cancelSubscription(key, { immediately: true });
    else if (action === "resume") {
      const cur = await getAccount(key);
      r = cur && ["canceled", "past_due", "unpaid", "expired"].includes(cur.status) ? await reactivateSaasClient(snap.data().sub_account_id) : await resumeSubscription(key);
    } else throw bad("Unknown action.");
    const acc = await getAccount(key);
    await col("SaasSubscription").doc(subscriptionId).set({ ...snap.data(), status: acc.status });
    return r;
  }

  // ------------------------------------------------------------- api keys ----
  async function createApiKey(agencyId, { name = "Default API Key", permissions = ["*"] } = {}) {
    await assertFeature(agencyId, "api_access", "API Access");
    const crypto = require("node:crypto");
    const token = `nnt_live_${crypto.randomBytes(24).toString("hex")}`;
    const prefix = token.slice(0, 12);
    const last4 = token.slice(-4);
    const keyHash = crypto.createHash("sha256").update(token).digest("hex");
    const now = clock();
    const docData = {
      agency_id: agencyId,
      name: String(name).trim() || "Default API Key",
      prefix,
      last4,
      key_hash: keyHash,
      permissions: Array.isArray(permissions) ? permissions : ["*"],
      created_at: iso(now),
      revoked_at: null,
    };
    const ref = await col("ApiKey").add(docData);
    await emit("api_key.created", { id: agencyKey(agencyId), agency_id: agencyId }, { key_id: ref.id, name: docData.name });
    return {
      id: ref.id,
      name: docData.name,
      key: token,
      prefix,
      last4,
      permissions: docData.permissions,
      created_at: docData.created_at,
    };
  }

  async function listApiKeys(agencyId) {
    const snap = await col("ApiKey").where("agency_id", "==", agencyId).limit(100).get();
    const keys = [];
    for (const d of snap.docs) {
      const data = d.data();
      if (!data.revoked_at) {
        keys.push({
          id: d.id,
          name: data.name,
          prefix: data.prefix,
          last4: data.last4,
          permissions: data.permissions || ["*"],
          created_at: data.created_at,
        });
      }
    }
    return keys.sort((a, b) => (a.created_at < b.created_at ? 1 : -1));
  }

  async function revokeApiKey(agencyId, keyId) {
    const snap = await col("ApiKey").doc(keyId).get();
    if (!snap.exists || snap.data().agency_id !== agencyId) {
      throw bad("API Key not found.");
    }
    const now = clock();
    await col("ApiKey").doc(keyId).set({
      ...snap.data(),
      revoked_at: iso(now),
    });
    await emit("api_key.revoked", { id: agencyKey(agencyId), agency_id: agencyId }, { key_id: keyId });
    return { ok: true, id: keyId };
  }

  // ------------------------------------------------------------- webhooks ----
  async function processWebhookEvent(event) {
    if (!event || !event.id) throw bad("Invalid webhook payload: event id missing.");
    const eventId = String(event.id);
    const eventType = String(event.type || "");
    const eventRef = col("BillingWebhookEvent").doc(eventId);
    const existing = await eventRef.get();
    if (existing.exists && existing.data().status === "processed") {
      return { ok: true, duplicate: true, event_id: eventId, type: eventType };
    }

    await eventRef.set({
      event_id: eventId,
      type: eventType,
      status: "processing",
      received_at: iso(clock()),
      data: event.data || {},
    });

    try {
      const obj = event.data?.object || {};
      if (eventType === "invoice.payment_succeeded") {
        if (obj.customer) {
          const snap = await col("BillingAccount").where("customer_id", "==", obj.customer).limit(1).get();
          if (!snap.empty) {
            const acc = { id: snap.docs[0].id, ...snap.docs[0].data() };
            if (acc.status === "past_due" || acc.status === "unpaid") {
              acc.status = acc.pause?.active ? "paused" : "active";
              Object.assign(acc, { attempt_count: 0, next_retry_at: null, last_failure: null, past_due_since: null, terminated_at: null });
              await saveAccount(acc);
            }
          }
        }
      } else if (eventType === "invoice.payment_failed") {
        if (obj.customer) {
          const snap = await col("BillingAccount").where("customer_id", "==", obj.customer).limit(1).get();
          if (!snap.empty) {
            const acc = { id: snap.docs[0].id, ...snap.docs[0].data() };
            await markPaymentFailed(acc, { code: "card_declined", message: "Recurring payment failed" }, clock());
            await saveAccount(acc);
          }
        }
      } else if (eventType === "customer.subscription.deleted") {
        if (obj.customer) {
          const snap = await col("BillingAccount").where("customer_id", "==", obj.customer).limit(1).get();
          if (!snap.empty) {
            const acc = { id: snap.docs[0].id, ...snap.docs[0].data() };
            acc.status = "canceled";
            acc.canceled_at = clock();
            acc.terminated_at = clock();
            acc.cancel_at_period_end = false;
            acc.pause = null;
            await saveAccount(acc);
          }
        }
      } else if (eventType === "charge.dispute.created") {
        if (obj.customer) {
          const snap = await col("BillingAccount").where("customer_id", "==", obj.customer).limit(1).get();
          if (!snap.empty) {
            await recordChargeback(snap.docs[0].id, {
              chargeId: obj.id,
              amountCents: obj.amount,
              reason: obj.reason || "fraudulent",
            });
          }
        }
      }

      await eventRef.update({
        status: "processed",
        processed_at: iso(clock()),
      });
      return { ok: true, duplicate: false, event_id: eventId, type: eventType };
    } catch (err) {
      await eventRef.update({
        status: "failed",
        error: err.message,
        failed_at: iso(clock()),
      });
      throw err;
    }
  }

  return {
    // keys
    agencyKey, subKey,
    // accounts
    getAccount, ensureAccount, getOverview, summarize, updateBillingDetails,
    // cards
    listPaymentMethods, addPaymentMethod, setDefaultPaymentMethod, removePaymentMethod, getCardExpirationAlert,
    // subscription
    startTrial, foundingOffer, previewPlanChange, subscribe, cancelSubscription, adminCancelSubscription, pauseSubscription, resumeSubscription, refundSubscription, recordChargeback, setAddon, renew, retryOpenInvoice, tick,
    // wallet & usage
    topUp, setAutoRecharge, setWalletOptions, adjustWallet, listWalletTransactions,
    assertCanSend, recordUsage, meterPremiumAction, getUsage, setRebilling,
    // plan access
    getAccess, agencyAccess, syncBillingLock, completeStripeConnect, countAgency, assertActiveAgency, assertFeature, assertWithinLimit, assertSubAccountModule, createSubAccount,
    // lifecycle
    lifecycle: lc, saasSettings, setSaasSettings, reactivateSaasClient, selfCancelSaasClient,
    // api keys
    createApiKey, listApiKeys, revokeApiKey,
    // webhooks
    processWebhookEvent,
    // lists
    listInvoices, listEvents, emit,
    // connect
    connectStripe, disconnectStripe,
    // saas
    listSaasPlans, saveSaasPlan, deleteSaasPlan, createSaasClient, listSaasSubscriptions, saasStats, saasSubscriptionAction,
    // internals other modules reuse
    _bill: bill, _saveAccount: saveAccount,
  };
}

module.exports = { createBillingService, BillingError };
