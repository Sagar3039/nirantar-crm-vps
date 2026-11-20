/**
 * Billing service (provider-agnostic, Firestore-backed). The system of record for platform and SaaS billing:
 * plans, proration, add-ons, dunning, wallets. The payment provider (providers/registry.js: Razorpay, legacy
 * Stripe, mock) is only the rail.
 *
 * createBillingService({ db, provider, clock }) -> service object.
 * `db` is the Admin Firestore instance (or a test fake), `provider` a PaymentProvider (providers/types.js) or an
 * old-contract provider (billing/provider.js `mock`), `clock` returns epoch ms (injectable for tests / sandbox).
 *
 * How money moves (B2, B3, B5, B7):
 *   1. Every charge first writes a PENDING invoice with a deterministic id (BillingInvoice/{reference}) that
 *      describes what happens when it is paid (`on_paid`) or fails (`on_failed`). The provider gets the attempt key
 *      `<reference>_a<n>` as its idempotency key / order receipt.
 *   2. The outcome - from the synchronous provider answer, a checkout confirmation or a webhook - goes through ONE
 *      function, applyPaymentOutcome(), which flips the invoice and applies its effect to the account inside a
 *      Firestore transaction, exactly once (succeeded -> paid + period / wallet / add-on; failed -> dunning or void;
 *      pending -> stays pending). Out-of-order and duplicate outcomes are no-ops.
 *   3. Money fields (wallet balance, credit, earnings, auto-recharge state) are only written inside transactions;
 *      every other account write is a transactional field patch, so a slow provider call can no longer overwrite a
 *      concurrent wallet debit.
 *   4. Subscription money operations (renewal, retry, plan change, add-on, pause, reactivation) hold a per-account
 *      lease (BillingLock/{key}), so overlapping ticks, retries and button clicks cannot charge twice.
 *
 * Collections (all written ONLY from here, never from the browser):
 *   BillingAccount/{agency_<id> | sub_<id>}   subscription, wallet, settings
 *   BillingPaymentMethod/{id}                 brand/last4/expiry or mandate details only - never a PAN
 *   BillingInvoice/{reference}                every charge, with its attempts and intended effect
 *   BillingProviderOrder/{provider}_{order}   provider order -> our invoice / setup (how webhooks find us)
 *   BillingLock/{key}                         per-account money-operation lease
 *   WalletTransaction/{id}                    immutable wallet ledger
 *   UsageEvent/{u_<hash of ref>}              one per usage event, created with its debits (metering.js, B4)
 *   BillingUsage/{agency_<id>_<YYYYMM>[_s<n>]} monthly usage roll-up (+ per sub-account); new usage goes to the shards
 *   BillingConfig/usage_policy                who pays the provider per service (whoPays.js; owner decision D3)
 *   BillingEvent/{id}                         event log
 *   BillingConfig/prices                      prices per non-USD currency (server only), BillingConfig/razorpay
 *   SaasPlan, SaasSubscription                agency reselling (SaaS mode)
 */
const crypto = require("node:crypto");
const core = require("./core");
const { createLifecycle } = require("./lifecycle");
const { ensureDefaultPipelines } = require("../lib/pipelines");
const { asPaymentProvider } = require("./providers/legacy");
const { providerInfo } = require("./providers/registry");
const { createMetering, mergeUsageDocs, ROLLUP_SHARDS } = require("./metering");
const { whoPays, mergePolicy } = require("./whoPays");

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

// ------------------------------------------------------------ constants ----
const LOCK_MS = 2 * 60 * 1000; // money-operation lease; also "an attempt this old that is still pending was interrupted"
const AR_PENDING_TTL_MS = 4 * core.DAY; // an async auto-recharge (Razorpay: debited ~36 h later) blocks the next one this long
const AR_BACKOFF_MS = [10 * 60 * 1000, 60 * 60 * 1000, 6 * 60 * 60 * 1000, 24 * 60 * 60 * 1000];
const AR_MAX_FAILURES = 4; // then auto-recharge switches itself off (and says so)
const CHECKOUT_TTL_MS = core.DAY; // an unpaid one-off checkout (plan change, top-up) expires after a day
const CHECKOUT_BUSY_MS = 60 * 60 * 1000; // the tick leaves an invoice alone while its checkout is this fresh
const PRICE_CACHE_MS = 30 * 1000;
const MICROS_PER_MINOR = core.MICROS_PER_CENT; // 1 cent = 1 paisa = 10,000 micros
const PAID = ["paid", "refunded", "partially_refunded"];
const RENEWABLE = ["trialing", "active", "past_due", "unpaid", "paused"];
const DUNNABLE = ["trialing", "active", "past_due", "paused"];
const DUE_STATUSES = ["active", "trialing", "past_due", "paused"];
const LOCK_CLEAR = {
  trial_end: null, cancel_at_period_end: false, canceled_at: null, terminated_at: null, deletion_reminders_sent: [],
  attempt_count: 0, next_retry_at: null, last_failure: null, past_due_since: null, pause: null,
};

const hashKey = (...parts) => crypto.createHash("sha256").update(parts.map((p) => (p === undefined || p === null ? "" : String(p))).join("|")).digest("base64url").slice(0, 22);
/** Deterministic invoice reference (<= 26 chars, so `<ref>_a<n>` fits Razorpay's 40-char receipt). */
const invoiceIdFor = (kind, ...parts) => `${kind}_${hashKey(...parts)}`;
const curOf = (acc) => String(acc?.currency || "usd").toLowerCase();
const dueOf = (inv) => inv.total_minor ?? inv.total_cents ?? 0;
const onFailedOf = (inv) => inv.on_failed || (["subscription", "saas"].includes(inv.type) ? "dunning" : "void");
const isoOrNull = (ms) => (ms ? new Date(ms).toISOString() : null);

function fmtMoney(minor, currency = "usd") {
  const cur = String(currency).toLowerCase();
  const major = (Number(minor) || 0) / 100;
  const n = major.toLocaleString(cur === "inr" ? "en-IN" : "en-US", { maximumFractionDigits: 2 });
  return cur === "usd" ? `$${n}` : cur === "inr" ? `₹${n}` : `${n} ${cur.toUpperCase()}`;
}

/** Prices for USD accounts: the code catalogue (core.js), unchanged. */
const USD_BOOK = {
  currency: "usd",
  available: true,
  plan: (id, interval) => {
    const p = core.getPlan(id);
    if (!p) throw bad("Unknown plan.");
    return core.planPrice(p, interval);
  },
  addon: (id) => core.getAddon(id)?.price_monthly ?? null,
  pause: () => core.PAUSE_PRICE_CENTS,
  wallet: () => ({ topupMin: 500, topupMax: 500000, rechargeMin: 1000, rechargeMax: 500000, thresholdMin: 500 }),
  usage: (category) => core.RATE_CARD[category]?.micros ?? null,
};

/**
 * Prices for another currency from BillingConfig/prices[<CUR>] (server-only, set by the owner), e.g.
 *   { INR: { starter: { month, year }, unlimited: {...}, agency_pro: {...}, addons: { workflow_premium: { month } | n },
 *            pause: { month } | n, wallet: { topup_min, topup_max, recharge_min?, recharge_max?, threshold_min? },
 *            usage: { sms_outbound: <micros per unit>, ... } } }   (all amounts in minor units; usage in micros)
 * A missing price refuses the operation: nothing is ever charged at a guessed price.
 */
function makeBook(currency, table) {
  const CUR = currency.toUpperCase();
  const missing = () => precondition(`Prices in ${CUR} are not set yet.`);
  const amount = (v, field) => {
    const n = v !== null && typeof v === "object" ? v[field] : v;
    return Number.isSafeInteger(n) && n >= 0 ? n : null;
  };
  return {
    currency,
    available: Boolean(table),
    plan(id, interval) {
      if (!core.getPlan(id)) throw bad("Unknown plan.");
      const n = amount(table?.[id], interval === "yearly" ? "year" : "month");
      if (n === null) throw missing();
      return n;
    },
    addon(id) {
      if (!core.getAddon(id)) return null;
      const n = amount(table?.addons?.[id], "month");
      if (n === null) throw missing();
      return n;
    },
    pause() {
      const n = amount(table?.pause, "month");
      if (n === null) throw missing();
      return n;
    },
    wallet() {
      const w = table?.wallet || {};
      const min = amount(w.topup_min);
      const max = amount(w.topup_max);
      if (min === null || max === null || min > max) throw precondition(`Wallet top-up limits in ${CUR} are not set yet.`);
      return { topupMin: min, topupMax: max, rechargeMin: amount(w.recharge_min) ?? min, rechargeMax: amount(w.recharge_max) ?? max, thresholdMin: amount(w.threshold_min) ?? 0 };
    },
    usage(category) {
      const n = table?.usage?.[category];
      return Number.isSafeInteger(n) && n >= 0 ? n : null;
    },
  };
}

function createBillingService({ db, provider: rawProvider, clock = () => Date.now(), lifecycle = null }) {
  const provider = asPaymentProvider(rawProvider);
  const col = (n) => db.collection(n);
  const iso = (ms) => new Date(ms).toISOString();
  const lc = lifecycle || createLifecycle({ db, clock });
  const warned = new Set();
  const warnOnce = (key, msg) => { if (!warned.has(key)) { warned.add(key); console.warn(msg); } };

  // ------------------------------------------------------------ accounts ----
  const agencyKey = (id) => `agency_${id}`;
  const subKey = (id) => `sub_${id}`;

  async function getAccount(key) {
    const snap = await col("BillingAccount").doc(key).get();
    return snap.exists ? { id: key, ...snap.data() } : null;
  }

  /**
   * Writes a whole account (status / settings changes computed from `acc`) inside a transaction, keeping the money
   * fields as they are NOW in Firestore: wallet balance, credit, earnings, auto-recharge state, provider customers.
   */
  async function saveAccount(acc) {
    acc.updated_at = iso(clock());
    const ref = col("BillingAccount").doc(acc.id);
    await db.runTransaction(async (tx) => {
      const snap = await tx.get(ref);
      const cur = snap.exists ? snap.data() : null;
      const next = strip(acc);
      if (cur) {
        next.wallet = { ...(next.wallet || cur.wallet || {}), balance_micros: cur.wallet?.balance_micros ?? next.wallet?.balance_micros ?? 0 };
        for (const f of ["credit_cents", "earnings_micros", "auto_recharge_state", "provider_customers"]) if (f in cur) next[f] = cur[f];
      }
      tx.set(ref, next);
    });
    return acc;
  }

  /** Field-level update in a transaction: `patch` is an object or (current) => object. Returns the new account. */
  async function patchAccount(key, patch) {
    const ref = col("BillingAccount").doc(key);
    return db.runTransaction(async (tx) => {
      const snap = await tx.get(ref);
      if (!snap.exists) throw precondition("Billing account not found.");
      const cur = snap.data();
      const p = typeof patch === "function" ? patch({ id: key, ...cur }) : patch;
      const { id: _ignored, ...fields } = p || {};
      const next = { ...cur, ...fields, updated_at: iso(clock()) };
      tx.set(ref, next);
      return { id: key, ...next };
    });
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
    // A sub-account pays in its agency's currency; a new agency in the provider's.
    let currency = provider.capabilities.defaultCurrency || "usd";
    if (!isAgency && agencyId) {
      const ag = await getAccount(agencyKey(agencyId));
      if (ag) currency = curOf(ag);
    }

    // Razorpay customers are created when a payment method is first set up, not for every account.
    const cust = provider.capabilities.eagerCustomer ? await provider.createCustomer({ email, name, reference: key }) : null;
    const now = clock();
    const acc = {
      id: key,
      scope: isAgency ? "agency" : "subaccount",
      owner_id: ownerId,
      agency_id: agencyId,
      currency,
      customer_id: cust?.customerId || null,
      customer_provider: cust ? provider.name : null,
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
    if (cust) await emit("customer.created", acc, { customer: cust.customerId });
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

  // -------------------------------------------------------------- prices ----
  let priceCache = null;
  async function priceConfig() {
    if (priceCache && Date.now() - priceCache.at < PRICE_CACHE_MS) return priceCache.data;
    const snap = await col("BillingConfig").doc("prices").get();
    priceCache = { at: Date.now(), data: (snap.exists && snap.data()) || {} };
    return priceCache.data;
  }
  async function priceBook(currency) {
    const cur = String(currency || "usd").toLowerCase();
    if (cur === "usd") return USD_BOOK;
    const cfg = await priceConfig();
    return makeBook(cur, cfg[cur.toUpperCase()] || null);
  }
  const bookFor = (acc) => priceBook(curOf(acc));
  const accountBasePrice = (acc, book) => {
    if (acc.plan_kind === "saas") return Number(acc.price_cents) || 0;
    const plan = core.getPlan(acc.plan_id);
    return plan ? book.plan(plan.id, acc.interval) : 0;
  };
  const addonsTotal = (acc, book, interval = acc.interval) =>
    Object.keys(acc.addons || {}).reduce((s, id) => s + (book.addon(id) || 0), 0) * (interval === "yearly" ? 12 : 1);

  // -------------------------------------------------------------- locks ----
  /** Takes the account's money-operation lease. Returns a lease id, or null when someone else holds it. */
  async function claimAccount(key, op, leaseMs = LOCK_MS) {
    const ref = col("BillingLock").doc(key);
    const id = `${op}:${crypto.randomBytes(6).toString("hex")}`;
    const ok = await db.runTransaction(async (tx) => {
      const snap = await tx.get(ref);
      const now = clock();
      if (snap.exists && snap.data().id && snap.data().until > now) return false;
      tx.set(ref, { id, op, until: now + leaseMs, taken_at: iso(now) });
      return true;
    });
    return ok ? id : null;
  }
  async function releaseAccount(key, leaseId) {
    const ref = col("BillingLock").doc(key);
    await db.runTransaction(async (tx) => {
      const snap = await tx.get(ref);
      if (snap.exists && snap.data().id === leaseId) tx.set(ref, { id: null, op: null, until: 0, released_at: iso(clock()) });
    });
  }
  async function withAccountLock(key, op, fn) {
    const leaseId = await claimAccount(key, op);
    if (!leaseId) throw new BillingError("aborted", "Another payment for this account is in progress. Try again in a minute.");
    try {
      return await fn();
    } finally {
      await releaseAccount(key, leaseId).catch((e) => console.warn(`[billing] lock release ${key}:`, e.message));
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

  const customerIdFor = (acc) => acc.provider_customers?.[provider.name] || (provider.capabilities.eagerCustomer ? acc.customer_id || null : null);
  const prefillFor = (acc) => {
    const bd = acc.billing_details || {};
    return { name: bd.name || "", email: bd.email || "", contact: bd.phone || "" };
  };

  /** The provider customer for this account, created on first use (Razorpay). */
  async function ensureProviderCustomer(acc) {
    const existing = customerIdFor(acc);
    if (existing) return existing;
    const bd = acc.billing_details || {};
    const { customerId } = await provider.createCustomer({ name: bd.name, email: bd.email, contact: bd.phone, reference: acc.id });
    await patchAccount(acc.id, (cur) => ({ provider_customers: { ...(cur.provider_customers || {}), [provider.name]: customerId } }));
    acc.provider_customers = { ...(acc.provider_customers || {}), [provider.name]: customerId };
    return customerId;
  }

  /** Can the current provider charge this saved method off-session? */
  async function chargeablePaymentMethod(acc, pmId = null) {
    const pm = await getPaymentMethod(pmId || acc.default_payment_method_id, acc.id);
    if (!pm) return { ok: false, code: "no_payment_method", message: "No payment method on file." };
    const usable = pm.provider ? pm.provider === provider.name : provider.capabilities.serverCardForm !== null;
    if (!usable) return { ok: false, code: "payment_method_unusable", message: "Your saved payment method can't be used for automatic payments any more. Add a payment method again in Settings → Billing." };
    if (pm.status === "inactive") return { ok: false, code: "payment_method_inactive", message: "Your bank cancelled or rejected the automatic-payment authorisation. Set up a payment method again in Settings → Billing." };
    if (pm.status === "pending") return { ok: false, code: "payment_method_pending", message: "Your bank has not confirmed the automatic-payment authorisation yet." };
    return { ok: true, pm };
  }

  /** Legacy card form (mock: Stripe test cards; Stripe: a pm_ id from Stripe Elements). */
  async function addPaymentMethod(key, cardInput, { makeDefault = false } = {}) {
    const form = provider.capabilities.serverCardForm;
    if (!form) throw precondition("Add a payment method with the secure checkout (Settings → Billing → Add payment method).");
    const acc = await ensureAccount(key);
    const live = form === "stripe_elements";
    let v;
    if (live) {
      if (!/^pm_[A-Za-z0-9_]+$/.test(String(cardInput?.payment_method_id || ""))) throw bad("Add the card with the secure card form.");
      v = { ok: true, card: { payment_method_id: String(cardInput.payment_method_id) } };
    } else {
      // B1: an explicit mock in production takes published test cards only, so real card numbers never reach us.
      if (provider.capabilities.testCardsOnly && !core.TEST_CARDS[core.digitsOnly(cardInput?.number)]) {
        throw bad("Payments are in test mode: only test card numbers are accepted. No card was saved.");
      }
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
    const pm = { account_key: key, provider: provider.name, provider_id: attached.id, ...v.card, is_default: isDefault, created_at: iso(clock()) };
    const ref = await col("BillingPaymentMethod").add(pm);
    if (isDefault) await applyDefault(acc, ref.id, existing);
    await emit("payment_method.attached", acc, { payment_method: attached.id, last4: v.card.last4 });

    // A card that now works clears a past-due subscription (Stripe: "update payment method then retry").
    if (acc.status === "past_due" && v.card.behavior !== "fail_on_charge" && v.card.behavior !== "insufficient_funds") {
      await retryOpenInvoice(key).catch(() => {});
    }
    return { id: ref.id, ...pm };
  }

  /** Flips only `is_default`, in a transaction on the current document: never brings back a status a webhook changed. */
  async function setPmDefaultFlag(pmId, isDefault) {
    const ref = col("BillingPaymentMethod").doc(pmId);
    await db.runTransaction(async (tx) => {
      const s = await tx.get(ref);
      if (s.exists && Boolean(s.data().is_default) !== isDefault) tx.set(ref, { ...s.data(), is_default: isDefault });
    });
  }

  async function applyDefault(acc, pmId, existing) {
    for (const p of existing) {
      if (p.id !== pmId && p.is_default) await setPmDefaultFlag(p.id, false);
    }
    await setPmDefaultFlag(pmId, true);
    acc.default_payment_method_id = pmId;
    await patchAccount(acc.id, { default_payment_method_id: pmId });
  }

  async function setDefaultPaymentMethod(key, pmId) {
    const acc = await ensureAccount(key);
    const pm = await getPaymentMethod(pmId, key);
    if (!pm) throw bad("Payment method not found.");
    if (pm.status === "inactive") throw precondition("This payment method was cancelled or revoked, so it cannot be the default. Set up a new one.");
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
    // Only the provider that saved it can cancel it (a mock card under Razorpay has nothing to cancel).
    if ((pm.provider || (provider.capabilities.serverCardForm ? provider.name : null)) === provider.name) {
      await provider.cancelPaymentMethod({ customerId: pm.customer_id || customerIdFor(acc), tokenId: pm.provider_id });
    }
    await col("BillingPaymentMethod").doc(pmId).delete();
    if (acc.default_payment_method_id === pmId) {
      acc.default_payment_method_id = null;
      await patchAccount(key, { default_payment_method_id: null });
      const next = others.find((p) => p.status !== "inactive");
      if (next) await applyDefault(acc, next.id, others);
    }
    await emit("payment_method.detached", acc, { last4: pm.last4 });
    return { ok: true };
  }

  /** Mandate limits for Razorpay setups (BillingConfig/razorpay, owner-editable; defaults = the RBI no-AFA limit). */
  async function mandateSettings() {
    const snap = await col("BillingConfig").doc("razorpay").get();
    const c = (snap.exists && snap.data()) || {};
    const limit = provider.capabilities.mandateAuthLimitMinor || 1500000;
    const ok = (n) => Number.isSafeInteger(n) && n >= 100;
    return {
      maxAmountMinor: ok(c.mandate_max_amount_minor) ? c.mandate_max_amount_minor : limit,
      emandateMaxAmountMinor: ok(c.emandate_max_amount_minor) ? c.emandate_max_amount_minor : limit,
      expireYears: Number.isInteger(c.mandate_expire_years) && c.mandate_expire_years >= 1 && c.mandate_expire_years <= 30 ? c.mandate_expire_years : 10,
    };
  }

  /**
   * A USD (mock-era) account that has never paid real money and holds no balance moves to the provider's currency
   * when it first uses it. Anything else needs a deliberate migration (B17), so it is refused with a clear message.
   */
  async function adoptProviderCurrency(acc) {
    const want = provider.capabilities.defaultCurrency;
    const cur = curOf(acc);
    if (!want || cur === want || (provider.capabilities.currencies || []).includes(cur)) return acc;
    const invoices = await listInvoices(acc.id);
    const realPaid = invoices.some((i) => PAID.includes(i.status) && i.provider && i.provider !== "mock" && dueOf(i) > 0);
    if (realPaid || (acc.wallet?.balance_micros || 0) !== 0 || (Number(acc.credit_cents) || 0) > 0) {
      throw precondition(`This account is billed in ${cur.toUpperCase()}, which ${provider.name} cannot charge. Contact support to move it to ${want.toUpperCase()}.`);
    }
    return patchAccount(acc.id, { currency: want });
  }

  /** payment_method_setup_start: a Checkout that authorises a token / mandate for automatic payments. */
  async function startPaymentMethodSetup(key, { method = "card" } = {}) {
    if (!provider.capabilities.hostedCheckout) throw precondition("Add a card with the card form in this payment mode.");
    const m = String(method || "card");
    if (!(provider.capabilities.methods || []).includes(m)) throw bad(`Unsupported payment method "${m}". Use ${(provider.capabilities.methods || []).join(", ")}.`);
    let acc = await ensureAccount(key);
    acc = await adoptProviderCurrency(acc);
    const customerId = await ensureProviderCustomer(acc);
    const cfg = await mandateSettings();
    const reference = `pm_${hashKey(key, crypto.randomUUID())}`;
    const { checkout, orderId } = await provider.startPaymentMethodSetup({
      customerId, reference, method: m, currency: curOf(acc),
      maxAmountMinor: m === "emandate" ? cfg.emandateMaxAmountMinor : cfg.maxAmountMinor,
      frequency: "as_presented", expireAt: clock() + cfg.expireYears * 365 * core.DAY,
      description: "Authorise automatic payments for your subscription and wallet", prefill: prefillFor(acc),
    });
    await col("BillingProviderOrder").doc(`${provider.name}_${orderId}`).set({
      provider: provider.name, order_id: orderId, kind: "setup", reference, account_key: key, customer_id: customerId,
      method: m, status: "open", created_at: iso(clock()),
    });
    return { checkout, reference };
  }

  /**
   * A saved payment method as the app shows it (also `overview.payment_methods`). Never the full number, email or
   * phone. `type` card | upi | emandate; `max_amount` (= max_amount_minor) is the mandate limit in minor units;
   * `expires_at` is ISO (cards also carry exp_month / exp_year).
   */
  const pmView = (id, pm) => {
    const type = pm.method || "card";
    const brand = pm.brand || (type === "card" ? "card" : type);
    const maxAmount = pm.max_amount_minor ?? null;
    return {
      id, provider: pm.provider || null, type, method: type, brand, network: brand, last4: pm.last4 || "", exp_month: pm.exp_month ?? null, exp_year: pm.exp_year ?? null,
      label: pm.label || (pm.last4 ? `${String(brand).toUpperCase()} •••• ${pm.last4}` : String(brand).toUpperCase()), vpa: pm.vpa || null,
      bank: pm.bank || null, bank_name: pm.bank || null, max_amount: maxAmount, max_amount_minor: maxAmount,
      expires_at: pm.expires_at || null, expire_at: pm.expires_at || null, status: pm.status || "active",
      is_default: Boolean(pm.is_default), created_at: pm.created_at || null,
    };
  };

  /** payment_method_setup_complete (also run by the webhook for a setup the browser never finished). */
  async function completePaymentMethodSetup(key, payload = {}, { verified = false } = {}) {
    const orderId = String(payload.razorpay_order_id || "");
    const paymentId = String(payload.razorpay_payment_id || "");
    const signature = String(payload.razorpay_signature || "");
    if (!orderId || !paymentId || (!verified && !signature)) throw bad("razorpay_payment_id, razorpay_order_id and razorpay_signature are required.");
    const mapRef = col("BillingProviderOrder").doc(`${provider.name}_${orderId}`);
    const map = await mapRef.get();
    if (!map.exists || map.data().account_key !== key || map.data().kind !== "setup") throw bad("This payment method setup was not found. Start again.");
    const m = map.data();
    if (m.status === "completed" && m.payment_method_id) {
      const done = await getPaymentMethod(m.payment_method_id, key);
      if (done) return { paymentMethod: pmView(done.id, done) };
    }
    const saved = await provider.completePaymentMethodSetup({ orderId, paymentId, signature, customerId: m.customer_id, verified });
    const acc = await ensureAccount(key);
    const pmId = `${provider.name}_${saved.tokenId}`;
    const d = saved.display || {};
    const pmRef = col("BillingPaymentMethod").doc(pmId);
    const before = await pmRef.get();
    const pm = {
      ...(before.exists ? before.data() : {}),
      account_key: key, provider: provider.name, provider_id: saved.tokenId, customer_id: saved.customerId, method: saved.method,
      brand: d.brand || saved.method, last4: d.last4 || "", exp_month: d.exp_month ?? null, exp_year: d.exp_year ?? null,
      issuer: d.issuer || null, vpa: d.vpa || null, bank: d.bank || null, label: d.label || saved.method,
      max_amount_minor: saved.maxAmountMinor, expires_at: saved.expiresAt ? iso(saved.expiresAt) : null, status: saved.status,
      email: saved.email || null, contact: saved.contact || null, setup_payment_id: saved.paymentId, setup_order_id: orderId,
      is_default: true, created_at: before.exists ? before.data().created_at : iso(clock()), updated_at: iso(clock()),
    };
    await pmRef.set(pm);
    await applyDefault(acc, pmId, (await listPaymentMethods(key)).filter((p) => p.id !== pmId));
    await mapRef.set({ ...m, status: "completed", payment_method_id: pmId, completed_at: iso(clock()) });
    // The INR 1 authorisation payment is returned to the customer.
    if (saved.captured && saved.authAmountMinor > 0) {
      await provider.refund({ paymentId: saved.paymentId, amountMinor: saved.authAmountMinor, idempotencyKey: `setup_${orderId}` })
        .catch((e) => console.warn(`[billing] auth refund ${orderId}:`, e.message));
    }
    await emit("payment_method.attached", acc, { payment_method: pmId, method: saved.method, last4: pm.last4, status: saved.status });
    // A past-due account is not charged from here: the open invoice offers Pay Now (Checkout), and the next scheduled
    // retry debits the new mandate (an off-session debit now could land next to a Pay Now payment).
    return { paymentMethod: pmView(pmId, pm) };
  }

  // ------------------------------------------------------- money engine ----
  function invoiceTotals(acc, lines) {
    const total = lines.reduce((s, l) => s + l.amount_cents, 0);
    const credit = Math.max(Number(acc.credit_cents) || 0, 0);
    const creditUsed = total > 0 ? Math.min(credit, total) : 0;
    const all = creditUsed > 0 ? [...lines.map((l) => ({ ...l })), { description: "Account credit applied", amount_cents: -creditUsed }] : lines.map((l) => ({ ...l }));
    return { lines: all, subtotal: total, creditUsed, creditCreated: total < 0 ? -total : 0, due: Math.max(total - creditUsed, 0) };
  }
  const invoiceNumber = (now) => `INV-${new Date(now).getUTCFullYear()}${String(new Date(now).getUTCMonth() + 1).padStart(2, "0")}-${Math.random().toString(36).slice(2, 8).toUpperCase()}`;

  /**
   * Creates the pending invoice (or the next attempt on an existing one) BEFORE any money moves.
   * States: new | paid (already done) | in_flight (an attempt is running) | stale (an interrupted attempt: re-drive
   * it with the same key) | awaiting (an on-session checkout is open).
   */
  async function beginAttempt(acc, spec, now) {
    const ref = col("BillingInvoice").doc(spec.id);
    return db.runTransaction(async (tx) => {
      const snap = await tx.get(ref);
      const cur = snap.exists ? snap.data() : null;
      if (cur && PAID.includes(cur.status)) return { state: "paid", inv: { id: spec.id, ...cur } };
      if (cur && cur.status === "pending") {
        const started = Date.parse(cur.attempt_started_at || cur.created_at || 0) || 0;
        return { state: now - started > LOCK_MS ? "stale" : "in_flight", inv: { id: spec.id, ...cur } };
      }
      if (cur && cur.status === "requires_action" && spec.session === "on" && cur.checkout) return { state: "awaiting", inv: { id: spec.id, ...cur } };
      let base;
      if (cur) {
        base = { ...cur };
      } else {
        const t = invoiceTotals(acc, spec.lines);
        base = {
          account_key: acc.id, agency_id: acc.agency_id || null, type: spec.type, description: spec.description,
          lines: t.lines, subtotal_cents: t.subtotal, total_cents: t.due, total_minor: t.due, currency: curOf(acc),
          credit_used_minor: t.creditUsed, credit_created_minor: t.creditCreated, reference: spec.id,
          on_paid: spec.on_paid || null, on_failed: spec.on_failed || null, session: spec.session || "off",
          number: invoiceNumber(now), created_at: iso(now),
          period_start: isoOrNull(spec.period_start ?? acc.current_period_start), period_end: isoOrNull(spec.period_end ?? acc.current_period_end),
          ...(spec.invoiceExtra || {}),
        };
      }
      const n = (cur?.attempt_count || 0) + 1;
      const history = cur?.attempt_key ? [...(cur.attempts || []), { key: cur.attempt_key, status: cur.attempt_status || null, payment_id: cur.provider_charge_id || null }].slice(-10) : cur?.attempts || [];
      const inv = {
        ...base, status: "pending", provider: provider.name, attempt_count: n, attempt_key: `${spec.id}_a${n}`, attempt_status: "pending",
        attempt_mode: spec.mode || "manual", attempt_started_at: iso(now), attempts: history, provider_charge_id: null, provider_order_id: null,
        checkout: null, failure_code: null, failure_message: null, paid_at: null,
      };
      tx.set(ref, inv);
      return { state: "new", inv: { id: spec.id, ...inv } };
    });
  }

  /** Provider order -> our invoice. Written before the provider can take any payment on that order. */
  async function recordProviderOrder(inv, orderId, kind) {
    if (!orderId) return;
    await col("BillingProviderOrder").doc(`${provider.name}_${orderId}`).set({
      provider: provider.name, order_id: orderId, kind, reference: inv.id, account_key: inv.account_key,
      attempt_key: inv.attempt_key || null, created_at: iso(clock()),
    });
    if (kind !== "recurring") return;
    const ref = col("BillingInvoice").doc(inv.id);
    await db.runTransaction(async (tx) => {
      const s = await tx.get(ref);
      if (s.exists && s.data().status === "pending" && s.data().attempt_key === inv.attempt_key && !s.data().provider_order_id) tx.set(ref, { ...s.data(), provider_order_id: orderId });
    });
  }

  /** Opens (or reopens) an on-session Checkout for an invoice: the customer pays now. */
  async function openCheckout(acc, inv) {
    const n = (inv.checkout_count || 0) + 1;
    const { checkout, orderId } = await provider.startOneTimePayment({
      customerId: customerIdFor(acc), amountMinor: dueOf(inv), currency: inv.currency || curOf(acc), reference: inv.id,
      receipt: `${inv.id}_c${n}`, description: inv.description, prefill: prefillFor(acc),
    });
    await recordProviderOrder(inv, orderId, "checkout");
    const ref = col("BillingInvoice").doc(inv.id);
    await db.runTransaction(async (tx) => {
      const s = await tx.get(ref);
      if (!s.exists || PAID.includes(s.data().status)) return;
      tx.set(ref, {
        ...s.data(), status: "requires_action", attempt_status: "requires_action", checkout, checkout_order_id: orderId,
        checkout_count: n, checkout_started_at: iso(clock()),
      });
    });
    return checkout;
  }

  /**
   * Charges an invoice: pending invoice first, then the provider, then applyPaymentOutcome.
   * spec: { id, type, description, lines, on_paid, on_failed: "dunning"|"void"|"auto_recharge", session: "on"|"off",
   *         mode: "auto"|"manual", pmId, period_start, period_end, now }
   * session "on" (the customer is here) with a hosted-checkout provider returns requires_action + checkout.
   * Returns { ok, status: succeeded|pending|failed|requires_action, invoice, account, failure, checkout, effects }.
   */
  const chargesCurrency = (acc) => (provider.capabilities.currencies || []).includes(curOf(acc));
  const currencyRefusal = (acc) => precondition(`This account is billed in ${curOf(acc).toUpperCase()}, which ${provider.name} cannot charge. Contact support to move it to ${String(provider.capabilities.defaultCurrency || "").toUpperCase()}.`);

  async function chargeInvoice(acc, spec) {
    if (!provider.configured) throw precondition(`Payments are unavailable right now: ${provider.problem || "the payment provider is not configured."}`);
    if (!chargesCurrency(acc)) throw currencyRefusal(acc);
    const now = spec.now ?? clock();
    const begun = await beginAttempt(acc, spec, now);
    const inv = begun.inv;
    if (begun.state === "paid") return { ok: true, status: "succeeded", invoice: inv, account: acc, failure: null, checkout: null, effects: {}, already: true };
    if (begun.state === "awaiting") return { ok: false, status: "requires_action", invoice: inv, account: acc, failure: null, checkout: inv.checkout, effects: {} };
    if (begun.state === "in_flight") return { ok: false, status: "pending", invoice: inv, account: acc, failure: null, checkout: null, effects: {}, in_flight: true };

    if (dueOf(inv) <= 0) return finish(await applyPaymentOutcome({ reference: inv.id, status: "succeeded", source: "sync" }));

    if (spec.session === "on" && provider.capabilities.hostedCheckout) {
      const checkout = await openCheckout(acc, inv);
      return { ok: false, status: "requires_action", invoice: { ...inv, status: "requires_action", checkout }, account: acc, failure: null, checkout, effects: {} };
    }

    const check = await chargeablePaymentMethod(acc, spec.pmId);
    let result;
    let pmDisplay = null;
    if (!check.ok) {
      result = { status: "failed", paymentId: null, orderId: null, failureCode: check.code, failureMessage: check.message };
    } else {
      const pm = check.pm;
      pmDisplay = { brand: pm.brand || null, last4: pm.last4 || "" };
      try {
        result = await provider.chargeOffSession({
          customerId: pm.customer_id || customerIdFor(acc),
          paymentMethod: { tokenId: pm.provider_id, behavior: pm.behavior, method: pm.method || "card", maxAmountMinor: pm.max_amount_minor ?? null, email: pm.email || null, contact: pm.contact || null },
          amountMinor: dueOf(inv), currency: inv.currency || curOf(acc), reference: inv.id, idempotencyKey: inv.attempt_key,
          description: inv.description, email: acc.billing_details?.email || null, contact: acc.billing_details?.phone || null,
          prefill: prefillFor(acc), orderId: begun.state === "stale" ? inv.provider_order_id || null : null,
          onOrder: (orderId, kind) => recordProviderOrder(inv, orderId, kind),
          transferTo: await saasDestination(acc),
        });
      } catch (err) {
        // A definite refusal is a failed payment; anything uncertain (network, 5xx, provider down) leaves the attempt
        // pending so the next run re-drives it with the same idempotency key instead of charging again.
        const definite = err && err.name === "BillingError" && !err.retryable && !["provider_unavailable", "idempotency_conflict"].includes(err.providerCode);
        if (!definite) throw err;
        result = { status: "failed", paymentId: null, orderId: null, failureCode: err.providerCode || err.reason || "payment_failed", failureMessage: err.message };
      }
    }
    return finish(await applyPaymentOutcome({
      reference: inv.id, status: result.status, paymentId: result.paymentId || null, orderId: result.orderId || null,
      failure: result.failureCode ? { code: result.failureCode, message: result.failureMessage } : null,
      checkout: result.checkout || null, channel: "off_session", source: "sync", pmDisplay,
    }), result);
  }

  function finish(out, result = {}) {
    const inv = out.invoice || null;
    const st = inv?.status;
    const status = PAID.includes(st) ? "succeeded" : st === "requires_action" ? "requires_action" : st === "pending" ? "pending" : "failed";
    const failure = status === "failed" || status === "requires_action"
      ? out.failure || (inv?.failure_code ? { code: inv.failure_code, message: inv.failure_message } : result.failureCode ? { code: result.failureCode, message: result.failureMessage } : null)
      : null;
    return { ok: status === "succeeded", status, invoice: inv, account: out.account || null, failure, checkout: status === "requires_action" ? inv?.checkout || result.checkout || null : null, effects: out.effectResults || {} };
  }

  /** What a paid invoice does to its account (pure). */
  function applyPaid(acc, inv, now) {
    const a = { ...acc, wallet: { ...(acc.wallet || {}) } };
    const op = inv.on_paid || {};
    const kind = op.kind || (["subscription", "saas"].includes(inv.type) ? "renewal" : null);
    const events = [["invoice.paid", { invoice: inv.id, amount: dueOf(inv), currency: inv.currency || "usd" }]];
    const effects = [];
    let walletTx = null;
    a.credit_cents = Math.max((Number(a.credit_cents) || 0) - (inv.credit_used_minor || 0), 0) + (inv.credit_created_minor || 0);
    if (kind === "plan") {
      if (op.clear_lock) Object.assign(a, LOCK_CLEAR);
      Object.assign(a, op.patch || {});
      if (op.event) events.push([op.event, op.event_data || {}]);
      for (const e of op.effects || []) effects.push(e);
    } else if (kind === "renewal") {
      if (RENEWABLE.includes(a.status)) {
        const interval = op.interval || (a.pause?.active ? "monthly" : a.interval);
        if ((inv.attempt_count || 1) <= 1 && op.period_end) {
          // First attempt (synchronous, or a debit that completed later): the period this invoice was for.
          let s = op.period_start;
          let e = op.period_end;
          if (e <= now) { s = now; e = core.addPeriod(now, interval); }
          a.current_period_start = s;
          a.current_period_end = e;
        } else if (!a.current_period_end || a.current_period_end <= now) {
          // A retry after a failure: access restarts now (unchanged GHL-style behaviour).
          a.current_period_start = now;
          a.current_period_end = core.addPeriod(now, interval);
        }
        a.status = a.pause?.active ? "paused" : "active";
        Object.assign(a, { trial_end: null, attempt_count: 0, next_retry_at: null, last_failure: null, past_due_since: null, terminated_at: null, deletion_reminders_sent: [] });
        if (a.scope === "subaccount" && a.plan_kind === "saas") effects.push({ kind: "saas_sync" });
      } else {
        events.push(["invoice.paid_while_inactive", { invoice: inv.id, status: a.status }]);
      }
    } else if (kind === "wallet_credit") {
      const amt = Number(op.amount_micros) || 0;
      const balance = (a.wallet.balance_micros || 0) + amt;
      a.wallet.balance_micros = balance;
      walletTx = {
        account_key: a.id, agency_id: a.agency_id || null, type: op.tx_type || "topup", description: op.tx_description || "Manual top-up",
        category: null, ref: inv.id, amount_micros: amt, balance_after_micros: balance, created_at: iso(now),
      };
      if (op.tx_type === "auto_recharge") {
        const st = a.auto_recharge_state || {};
        const mine = !st.pending_invoice || st.pending_invoice === inv.id;
        a.auto_recharge_state = { ...st, pending_invoice: mine ? null : st.pending_invoice, pending_since: mine ? null : st.pending_since || null, failures: 0, last_error: null, next_attempt_at: null };
      }
      events.push(["wallet.topped_up", { invoice: inv.id, amount_micros: amt, auto: op.tx_type === "auto_recharge" }]);
    } else if (kind === "addon") {
      a.addons = { ...(a.addons || {}), [op.addon_id]: { added_at: iso(now) } };
      events.push(["customer.subscription.updated", { addon: op.addon_id, enabled: true }]);
    } else if (kind === "pause") {
      Object.assign(a, op.patch || {});
      effects.push({ kind: "pause", reason: op.reason || null });
    }
    a.updated_at = iso(now);
    return { acc: a, walletTx, events, effects };
  }

  /**
   * A subscription payment failed. GoHighLevel: access continues for GRACE_DAYS from the first
   * failure, retries continue until DUNNING_WINDOW_DAYS, then the account is locked ("unpaid")
   * and the retention clock starts. Pure: returns the new account, events and effects.
   */
  function dunningState(acc, failure, now) {
    const a = { ...acc };
    const events = [];
    const effects = [];
    const firstFailure = a.status !== "past_due";
    if (!a.past_due_since) a.past_due_since = now;
    a.attempt_count = (a.attempt_count || 0) + 1;
    a.last_failure = { code: failure.code, message: failure.message };
    const windowEnd = a.past_due_since + core.DUNNING_WINDOW_DAYS * core.DAY;
    if (now >= windowEnd) {
      Object.assign(a, { status: "unpaid", next_retry_at: null, terminated_at: now, pause: null });
      events.push(["customer.subscription.updated", { status: "unpaid" }]);
    } else {
      a.status = "past_due";
      const gap = core.DUNNING_RETRY_DAYS[Math.min(a.attempt_count - 1, core.DUNNING_RETRY_DAYS.length - 1)] * core.DAY;
      a.next_retry_at = Math.min(now + gap, windowEnd);
    }
    // SaaS auto-pause: the client's published workflows go to draft when it gets locked.
    if (firstFailure && a.scope === "subaccount" && a.plan_kind === "saas" && a.agency_id) effects.push({ kind: "saas_auto_pause" });
    a.updated_at = iso(now);
    return { acc: a, events, effects };
  }

  /** Auto-recharge failed: back off (10 min, 1 h, 6 h, 24 h), switch off after AR_MAX_FAILURES. Pure. */
  function rechargeFailedState(acc, invoiceId, message, now) {
    const st = acc.auto_recharge_state || {};
    if (st.pending_invoice && st.pending_invoice !== invoiceId) return null; // another attempt owns the slot
    const failures = (st.failures || 0) + 1;
    const a = {
      ...acc,
      auto_recharge_state: {
        ...st, pending_invoice: null, pending_since: null, failures, last_failed_at: now, last_error: String(message || "Auto-recharge failed.").slice(0, 300),
        next_attempt_at: now + AR_BACKOFF_MS[Math.min(failures - 1, AR_BACKOFF_MS.length - 1)],
      },
    };
    const events = [["wallet.auto_recharge_failed", { error: a.auto_recharge_state.last_error, failures }]];
    if (failures >= AR_MAX_FAILURES) {
      a.auto_recharge_state.next_attempt_at = null; // switched off: nothing left for billingUsageSweep to retry
      a.wallet = { ...(a.wallet || {}), auto_recharge: { ...(a.wallet?.auto_recharge || {}), enabled: false } };
      events.push(["wallet.auto_recharge_disabled", { failures }]);
    }
    a.updated_at = iso(now);
    return { acc: a, events };
  }

  /**
   * THE single entry point for payment outcomes (synchronous charges, checkout confirmations, webhooks).
   * Idempotent and order-safe: a paid invoice stays paid; a failure for another / older attempt is ignored; a
   * duplicate success is recorded for review, never applied twice.
   *   channel "off_session": a saved-method charge (failures drive dunning for automatic attempts)
   *   channel "checkout":    the customer paying in a Checkout (a failure only records; they can try again)
   */
  async function applyPaymentOutcome({ reference, status, paymentId = null, orderId = null, amountMinor = null, currency = null, failure = null, checkout = null, channel = "off_session", source = "sync", pmDisplay = null } = {}) {
    if (!reference) return { ignored: "no_reference" };
    if (!["succeeded", "failed", "pending", "requires_action"].includes(status)) throw bad(`Unknown payment status "${status}".`);
    const now = clock();
    const invRef = col("BillingInvoice").doc(String(reference));
    const out = await db.runTransaction(async (tx) => {
      const snap = await tx.get(invRef);
      if (!snap.exists) return { ignored: "unknown_reference", events: [], effects: [] };
      const inv = { id: invRef.id, ...snap.data() };
      const accRef = col("BillingAccount").doc(inv.account_key);
      const accSnap = await tx.get(accRef);
      const acc = accSnap.exists ? { id: inv.account_key, ...accSnap.data() } : null;
      const res = { reference: inv.id, previous: inv.status, events: [], effects: [], account: acc, invoice: inv };
      const write = (next) => {
        tx.set(invRef, strip(next));
        res.invoice = next;
      };
      const withPm = pmDisplay ? { payment_method: pmDisplay } : {};

      if (status === "succeeded") {
        const wrongAmount = amountMinor !== null && amountMinor !== undefined && amountMinor !== dueOf(inv);
        const wrongCurrency = Boolean(currency) && String(currency).toLowerCase() !== (inv.currency || "usd");
        if (wrongAmount || wrongCurrency) {
          write({ ...inv, review: wrongAmount ? "amount_mismatch" : "currency_mismatch", review_payment_id: paymentId || null });
          res.events.push(["invoice.payment_mismatch", { invoice: inv.id, payment: paymentId, amount: amountMinor, currency }]);
          return { ...res, ignored: wrongAmount ? "amount_mismatch" : "currency_mismatch" };
        }
        if (PAID.includes(inv.status)) {
          if (paymentId && inv.provider_charge_id && paymentId !== inv.provider_charge_id && !(inv.extra_payment_ids || []).includes(paymentId)) {
            write({ ...inv, extra_payment_ids: [...(inv.extra_payment_ids || []), paymentId], review: "duplicate_payment" });
            res.events.push(["invoice.duplicate_payment", { invoice: inv.id, payment: paymentId }]);
          }
          return { ...res, already: "paid" };
        }
        const paid = {
          ...inv, ...withPm, status: "paid", paid_at: iso(now), attempt_status: "succeeded",
          provider_charge_id: paymentId || inv.provider_charge_id || null, provider_order_id: orderId || inv.provider_order_id || null,
          failure_code: null, failure_message: null, checkout: null, ...(inv.status === "void" ? { paid_after_void: true } : {}),
        };
        write(paid);
        if (acc) {
          const applied = applyPaid(acc, paid, now);
          tx.set(accRef, strip(applied.acc));
          if (applied.walletTx) tx.set(col("WalletTransaction").doc(`wtx_${inv.id}`), applied.walletTx);
          res.account = applied.acc;
          res.events.push(...applied.events);
          res.effects.push(...applied.effects);
        } else {
          res.events.push(["invoice.paid", { invoice: inv.id }]);
        }
        return { ...res, applied: "paid" };
      }

      if (PAID.includes(inv.status) || inv.status === "void") return { ...res, already: inv.status };
      const f = {
        code: failure?.code || (status === "requires_action" ? "authentication_required" : "payment_failed"),
        message: failure?.message || (status === "requires_action" ? "This payment needs your approval." : "The payment failed."),
      };
      if (channel === "checkout") {
        if (status === "failed") {
          write({ ...inv, last_checkout_failure: { code: f.code, message: f.message, payment_id: paymentId, at: iso(now) } });
          return { ...res, applied: "checkout_failed", failure: f };
        }
        return { ...res, ignored: "checkout_pending" };
      }
      if (source === "webhook" && paymentId && inv.provider_charge_id && paymentId !== inv.provider_charge_id) return { ...res, ignored: "other_attempt" };
      if (status === "pending") {
        if (inv.status !== "pending") return { ...res, ignored: "not_pending" };
        write({ ...inv, ...withPm, attempt_status: "pending", provider_charge_id: paymentId || inv.provider_charge_id || null, provider_order_id: orderId || inv.provider_order_id || null });
        return { ...res, applied: "pending" };
      }
      if (inv.status !== "pending" || (inv.attempt_status && inv.attempt_status !== "pending")) return { ...res, already: `attempt_${inv.attempt_status || inv.status}` };

      const onFailed = onFailedOf(inv);
      let next;
      if (status === "requires_action") {
        next = {
          ...inv, ...withPm, status: onFailed === "auto_recharge" ? "void" : "requires_action", attempt_status: "requires_action",
          checkout: onFailed === "auto_recharge" ? null : checkout || inv.checkout || null, checkout_order_id: orderId || inv.checkout_order_id || null,
          checkout_started_at: iso(now), failure_code: f.code, failure_message: f.message,
        };
      } else {
        next = {
          ...inv, ...withPm, status: onFailed === "dunning" ? "open" : "void", attempt_status: "failed", failure_code: f.code, failure_message: f.message,
          provider_charge_id: paymentId || inv.provider_charge_id || null, provider_order_id: orderId || inv.provider_order_id || null,
        };
      }
      write(next);
      res.events.push(["invoice.payment_failed", { invoice: inv.id, amount: dueOf(inv), failure: f.code, requires_action: status === "requires_action" }]);
      if (acc && onFailed === "dunning" && inv.attempt_mode === "auto" && DUNNABLE.includes(acc.status)) {
        const d = dunningState(acc, f, now);
        tx.set(accRef, strip(d.acc));
        res.account = d.acc;
        res.events.push(...d.events);
        res.effects.push(...d.effects);
      }
      if (acc && onFailed === "auto_recharge") {
        const r = rechargeFailedState(acc, inv.id, f.message, now);
        if (r) {
          tx.set(accRef, strip(r.acc));
          res.account = r.acc;
          res.events.push(...r.events);
        }
      }
      return { ...res, applied: status === "requires_action" ? "requires_action" : "failed", failure: f };
    });
    const who = out.account || (out.invoice ? { id: out.invoice.account_key, agency_id: out.invoice.agency_id } : null);
    for (const [type, data] of out.events || []) await emit(type, who, { ...data, source });
    out.effectResults = out.effects?.length && out.account ? await runEffects(out.effects, out.account) : {};
    return out;
  }

  async function runEffects(effects, acc) {
    const results = {};
    for (const e of effects) {
      try {
        if (e.kind === "pause") results.pause = await pauseEffects(acc, e);
        else if (e.kind === "saas_auto_pause") {
          const s = await saasSettings(acc.agency_id);
          if (s.auto_pause) await lc.draftWorkflows([acc.owner_id], "saas_payment_failed");
        } else if (e.kind === "saas_sync") await syncSaasSubscriptionStatus(acc.owner_id);
      } catch (err) {
        console.warn(`[billing] ${e.kind} after payment for ${acc.id}:`, err.message);
      }
    }
    return results;
  }

  /** A SaaS client pays the agency: with live Stripe the charge is a destination charge (null for everyone else). */
  async function saasDestination(acc) {
    if (acc?.plan_kind !== "saas" || !acc.agency_id) return null;
    const agency = await getAccount(agencyKey(acc.agency_id));
    return agency?.stripe_connect?.connected ? agency.stripe_connect.account_id || null : null;
  }

  function renewalLines(acc, book) {
    if (acc.pause?.active) return [{ description: "Pause Account plan (monthly)", amount_cents: book.pause() }];
    const label = acc.plan_kind === "saas" ? acc.plan_name || "Plan" : core.getPlan(acc.plan_id)?.name || "Plan";
    const lines = [{ description: `${label} (${acc.interval === "yearly" ? "yearly" : "monthly"})`, amount_cents: accountBasePrice(acc, book) }];
    for (const id of Object.keys(acc.addons || {})) {
      const a = core.getAddon(id);
      if (a) lines.push({ description: `Add-on: ${a.name}`, amount_cents: book.addon(id) * (acc.interval === "yearly" ? 12 : 1) });
    }
    return lines;
  }

  /**
   * The result of a customer-facing money action that did not complete synchronously:
   *   { ok: false, status: "requires_action", checkout, invoice }   pay it now (Checkout), then invoice_pay_complete
   *   { ok: false, status: "pending", invoice }                       the provider is still processing it
   * A completed action has no `status` (unchanged answers); a declined payment throws failed-precondition.
   */
  function notDone(r, extra = {}) {
    if (r.status === "requires_action") return { ok: false, status: "requires_action", requires_action: true, checkout: r.checkout, invoice: r.invoice, ...extra };
    if (r.status === "pending") return { ok: false, status: "pending", pending: true, invoice: r.invoice, ...extra };
    throw new BillingError("failed-precondition", r.failure?.message || "Payment failed.");
  }

  // -------------------------------------------------------- subscription ----
  function planChangeQuote(acc, { planId, interval }, now, book) {
    const plan = core.getPlan(planId);
    if (!plan) throw bad("Unknown plan.");
    if (!["monthly", "yearly"].includes(interval)) throw bad("Interval must be monthly or yearly.");
    const newPrice = book.plan(plan.id, interval);
    const live = acc.status === "active" && acc.plan_kind === "platform";
    if (!live) {
      return { mode: "start", lines: [{ description: `${plan.name} (${interval})`, amount_cents: newPrice }], plan, interval, net_cents: newPrice, period_start: now, period_end: core.addPeriod(now, interval) };
    }
    if (acc.plan_id === planId && acc.interval === interval) throw bad("You are already on this plan.");
    const oldPlan = core.getPlan(acc.plan_id);
    const oldPrice = accountBasePrice(acc, book);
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
    const book = await bookFor(acc);
    const q = planChangeQuote(acc, { planId, interval }, clock(), book);
    let blocked = null;
    try { await assertFitsPlan(acc, q.plan); } catch (e) { blocked = e.message; }
    return { mode: q.mode, lines: q.lines, net_cents: q.net_cents, currency: curOf(acc).toUpperCase(), period_end: iso(q.period_end), credit_cents: acc.credit_cents || 0, blocked_reason: blocked };
  }

  /** Founding-member offer: seats left and whether it is open (BillingConfig/founding { seats, claimed, enabled }). */
  async function foundingOffer() {
    const snap = await col("BillingConfig").doc("founding").get();
    const cfg = snap.exists ? snap.data() : {};
    const seats = Number(cfg.seats ?? core.FOUNDING_SEATS), claimed = Number(cfg.claimed || 0);
    return { enabled: cfg.enabled !== false, seats, claimed, left: Math.max(0, seats - claimed), days: core.FOUNDING_DAYS };
  }

  /**
   * Signup step 2 (GHL): pick a plan, add a card -> 14-day free trial on that plan.
   * Nothing is charged now; the plan is billed automatically when the trial ends.
   */
  async function startTrial(key, { planId = core.DEFAULT_TRIAL_PLAN, interval = "monthly", card = null, paymentMethodId = null, founding = false } = {}) {
    const acc = await ensureAccount(key);
    if (acc.scope !== "agency") throw precondition("Only agencies start a platform trial.");
    if (acc.status !== "incomplete") throw precondition("Your free trial has already been used. Choose a plan to continue.");
    const plan = core.getPlan(planId);
    if (!plan) throw bad("Unknown plan.");
    if (!["monthly", "yearly"].includes(interval)) throw bad("Interval must be monthly or yearly.");
    if (card) await addPaymentMethod(key, card, { makeDefault: true });
    else if (paymentMethodId) {
      // A method saved earlier (Razorpay: payment_method_setup_*) becomes the one the trial will bill.
      const pm = await getPaymentMethod(paymentMethodId, key);
      if (!pm) throw bad("Payment method not found.");
      if (pm.status === "inactive") throw precondition("This payment method was cancelled by the bank. Set up a payment method again.");
      if (acc.default_payment_method_id !== pm.id) await applyDefault(acc, pm.id, await listPaymentMethods(key));
    }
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
    const next = await patchAccount(key, {
      status: "trialing", plan_id: plan.id, interval,
      trial_end: now + days * core.DAY, current_period_start: now, current_period_end: now + days * core.DAY,
      trial_started_at: iso(now), founding_member: Boolean(founding), ...(founding ? { founding_joined_at: iso(now) } : {}),
    });
    await emit("customer.subscription.created", next, { plan: plan.id, interval, trial: true });
    return { ok: true, account: await summaryOf(next) };
  }

  async function subscribe(key, { planId, interval = "monthly", paymentMethodId = null }) {
    const first = await ensureAccount(key);
    if (first.scope !== "agency") throw precondition("Only agencies can subscribe to a platform plan.");
    return withAccountLock(key, "subscribe", async () => {
      const acc = await getAccount(key);
      const now = clock();
      const book = await bookFor(acc);
      const q = planChangeQuote(acc, { planId, interval }, now, book);
      await assertFitsPlan(acc, q.plan);
      const pm = paymentMethodId || acc.default_payment_method_id;
      if (!pm) throw precondition("Add a payment method before subscribing.");

      const lines = [...q.lines];
      if (q.mode === "start") {
        for (const id of Object.keys(acc.addons || {})) {
          const a = core.getAddon(id);
          if (a) lines.push({ description: `Add-on: ${a.name}`, amount_cents: book.addon(id) * (interval === "yearly" ? 12 : 1) });
        }
      }
      const description = q.mode === "start" ? `${q.plan.name} subscription` : `Plan change to ${q.plan.name}`;
      const r = await chargeInvoice(acc, {
        // Same request on the same account state = same invoice: a double click cannot charge twice.
        id: invoiceIdFor("sub", key, planId, interval, acc.status, acc.plan_id, acc.interval, acc.current_period_start, acc.current_period_end),
        type: q.mode === "start" ? "subscription" : "proration", description, lines, period_start: q.period_start, period_end: q.period_end,
        on_paid: {
          kind: "plan", clear_lock: true,
          patch: { plan_id: q.plan.id, interval, current_period_start: q.period_start, current_period_end: q.period_end, status: "active" },
          event: acc.status === "active" ? "customer.subscription.updated" : "customer.subscription.created", event_data: { plan: q.plan.id, interval },
        },
        on_failed: "void", session: "on", mode: "manual", pmId: pm, now,
      });
      if (!r.ok) return notDone(r, { account: await summaryOf(acc, book) });
      return { ok: true, invoice: r.invoice, account: await summaryOf(r.account || (await getAccount(key)), book) };
    });
  }

  async function cancelSubscription(key, { immediately = false, reason = "user_canceled" } = {}) {
    const acc = await ensureAccount(key);
    if (!["active", "trialing", "past_due", "suspended", "paused", "incomplete"].includes(acc.status)) throw precondition("There is no active subscription to cancel.");
    const now = clock();
    const patch = immediately || ["trialing", "past_due", "suspended", "paused", "incomplete"].includes(acc.status)
      ? { status: "canceled", canceled_at: now, terminated_at: now, cancel_at_period_end: false, cancel_reason: reason, next_retry_at: null, pause: null }
      : { cancel_at_period_end: true, cancel_reason: reason };
    const next = await patchAccount(key, patch);
    await emit(next.status === "canceled" ? "customer.subscription.deleted" : "customer.subscription.updated", next, { cancel_at_period_end: next.cancel_at_period_end, reason });
    return { ok: true, account: await summaryOf(next) };
  }

  async function adminCancelSubscription(key, { reason = "admin_action", immediately = true } = {}) {
    await ensureAccount(key);
    const now = clock();
    const patch = immediately
      ? { status: "canceled", canceled_at: now, terminated_at: now, pause: null, cancel_at_period_end: false, cancel_reason: reason, canceled_by: "admin", next_retry_at: null }
      : { cancel_at_period_end: true, cancel_reason: reason, canceled_by: "admin" };
    const next = await patchAccount(key, patch);
    await emit(next.status === "canceled" ? "customer.subscription.deleted" : "customer.subscription.updated", next, {
      admin: true,
      reason,
      cancel_at_period_end: next.cancel_at_period_end,
    });
    return { ok: true, account: await summaryOf(next) };
  }

  /** Side effects of the pause plan once it is paid: lock-out work that is not part of the account document. */
  async function pauseEffects(acc, e) {
    const now = clock();
    const subIds = await lc.agencySubAccountIds(acc.owner_id);
    const drafted = await lc.draftWorkflows(subIds, "agency_paused");
    const saas = await col("SaasSubscription").where("agency_id", "==", acc.owner_id).limit(1000).get();
    let saasCanceled = 0;
    for (const d of saas.docs) {
      const subAcc = await getAccount(subKey(d.data().sub_account_id));
      if (!subAcc || !["active", "trialing", "past_due"].includes(subAcc.status)) continue;
      await patchAccount(subAcc.id, { status: "canceled", canceled_at: now, terminated_at: now, cancel_reason: "agency_paused", next_retry_at: null, cancel_at_period_end: false });
      await col("SaasSubscription").doc(d.id).set({ ...d.data(), status: "canceled" });
      saasCanceled++;
    }
    await emit("customer.subscription.paused", acc, { reason: e.reason, workflows_drafted: drafted, saas_canceled: saasCanceled });
    return { workflows_drafted: drafted, saas_canceled: saasCanceled };
  }

  /**
   * GoHighLevel "Pause Account" plan: $27/month, charged now. The agency and every sub-account
   * are locked out, published workflows go to draft, SaaS client subscriptions are cancelled
   * (and do not restart on resume). Data is kept for as long as the pause plan is paid.
   */
  async function pauseSubscription(key, { reason = "user_requested" } = {}) {
    const first = await ensureAccount(key);
    if (first.scope !== "agency") throw precondition("Only agencies can pause their account.");
    return withAccountLock(key, "pause", async () => {
      const acc = await getAccount(key);
      if (acc.status !== "active") throw precondition("Only an active, paid subscription can be paused.");
      const now = clock();
      const book = await bookFor(acc);
      const end = core.addPeriod(now, "monthly");
      const r = await chargeInvoice(acc, {
        id: invoiceIdFor("pz", key, acc.current_period_start, acc.current_period_end, acc.updated_at),
        type: "subscription", description: "Account pause", lines: [{ description: "Pause Account plan (monthly)", amount_cents: book.pause() }],
        period_start: now, period_end: end,
        on_paid: {
          kind: "pause", reason: String(reason || "").slice(0, 300),
          patch: {
            status: "paused", cancel_at_period_end: false, current_period_start: now, current_period_end: end,
            pause: { active: true, since: now, reason: String(reason || "").slice(0, 300), resume_plan_id: acc.plan_id, resume_interval: acc.interval },
          },
        },
        on_failed: "void", session: "on", mode: "manual", now,
      });
      if (!r.ok) return notDone(r, { account: await summaryOf(acc, book) });
      const fx = r.effects.pause || { workflows_drafted: 0, saas_canceled: 0 };
      return { ok: true, account: await summaryOf(r.account || (await getAccount(key)), book), invoice: r.invoice, workflows_drafted: fx.workflows_drafted, saas_canceled: fx.saas_canceled };
    });
  }

  /** "Reactivate Account" from the pause plan: bills the original plan for a fresh period, access returns at once. */
  async function reactivatePaused(acc, { planId = null, interval = null } = {}) {
    const plan = core.getPlan(planId || acc.pause?.resume_plan_id || acc.plan_id);
    if (!plan) throw bad("Unknown plan.");
    await assertFitsPlan(acc, plan);
    const iv = interval || acc.pause?.resume_interval || "monthly";
    const now = clock();
    const book = await bookFor(acc);
    const end = core.addPeriod(now, iv);
    const r = await chargeInvoice(acc, {
      id: invoiceIdFor("rx", acc.id, plan.id, iv, acc.pause?.since, acc.updated_at),
      type: "subscription", description: `${plan.name} subscription (reactivated)`,
      lines: renewalLines({ ...acc, plan_id: plan.id, interval: iv, pause: null }, book), period_start: now, period_end: end,
      on_paid: {
        kind: "plan", clear_lock: true, patch: { plan_id: plan.id, interval: iv, current_period_start: now, current_period_end: end, status: "active" },
        event: "customer.subscription.resumed", event_data: { plan: plan.id, from: "pause" },
      },
      on_failed: "void", session: "on", mode: "manual", now,
    });
    if (!r.ok) return notDone(r, { account: await summaryOf(acc, book) });
    return { ok: true, account: await summaryOf(r.account || (await getAccount(acc.id)), book), invoice: r.invoice };
  }

  async function resumeSubscription(key, opts = {}) {
    const acc = await ensureAccount(key);
    const now = clock();
    if (acc.status === "paused" || (acc.status === "past_due" && acc.pause?.active)) {
      return withAccountLock(key, "reactivate", async () => reactivatePaused(await getAccount(key), opts));
    }
    if (acc.status === "suspended") {
      // Suspension (chargeback / policy) is lifted by the platform, never by the suspended account itself.
      if (!opts.admin) throw new BillingError("permission-denied", "This account is suspended. Contact support to restore it.");
      const next = await patchAccount(key, {
        status: acc.previous_status || (acc.trial_end && acc.trial_end > now ? "trialing" : "active"),
        suspended_at: null, suspension_reason: null, previous_status: null,
      });
      await emit("customer.subscription.resumed", next, {});
      return { ok: true, account: await summaryOf(next) };
    }
    if (!(acc.status === "active" && acc.cancel_at_period_end)) throw precondition("This subscription is not scheduled to cancel or suspended.");
    const next = await patchAccount(key, { cancel_at_period_end: false });
    await emit("customer.subscription.updated", next, { cancel_at_period_end: false });
    return { ok: true, account: await summaryOf(next) };
  }

  // ------------------------------------------------- refunds & disputes ----
  /**
   * Records a refund on its invoice exactly once per provider refund id (admin action, synchronous answer and the
   * refund webhooks converge here), all in one transaction:
   *   - only money we took: a refund for an invoice that is not paid yet is retried later while the payment is still
   *     pending (webhooks arrive out of order), and otherwise only noted on the invoice for review;
   *   - monotonic: pending -> succeeded, either -> failed (money back); never succeeded -> pending, never out of failed;
   *   - a wallet top-up refund takes the money back out of the wallet, floored at zero (a refund made in the Razorpay
   *     dashboard can exceed what is left: the rest is recorded as unrecovered_micros); an admin refund already took
   *     it when it placed its hold (refundSubscription), so consuming the hold moves no money twice. A webhook that
   *     overtakes the admin call consumes the open hold of the same amount.
   */
  const REFUND_RANK = { pending: 1, succeeded: 2 };
  async function recordRefund({ invoiceId, refundId, amountMinor = null, status = "succeeded", reason = null, source = "admin", holdKey = null }) {
    const ref = col("BillingInvoice").doc(invoiceId);
    const now = clock();
    const out = await db.runTransaction(async (tx) => {
      const s = await tx.get(ref);
      if (!s.exists) return { ignored: "unknown_invoice" };
      const inv = s.data();
      const accRef = col("BillingAccount").doc(inv.account_key);
      const accSnap = await tx.get(accRef);
      if (!PAID.includes(inv.status)) {
        if (inv.status === "pending") throw new BillingError("aborted", "This payment is not recorded as paid yet; the refund is retried later.");
        const unapplied = { ...(inv.unapplied_refunds || {}) };
        if (unapplied[refundId]?.status === status) return { ignored: "not_paid", already: true, invoice: { id: invoiceId, ...inv } };
        unapplied[refundId] = { amount: amountMinor ?? null, status, source, at: iso(now) };
        tx.set(ref, { ...inv, unapplied_refunds: unapplied, review: inv.review || "refund_on_unpaid_invoice" });
        return { ignored: "not_paid", invoice: { id: invoiceId, ...inv } };
      }
      const refunds = { ...(inv.refunds || {}) };
      const holds = { ...(inv.refund_holds || {}) };
      const prev = refunds[refundId] || null;
      const counted = (r) => r && r.status !== "failed";
      const isTopUp = inv.type === "wallet_topup";
      const total = dueOf(inv);
      let refunded = inv.refunded_cents || 0;
      let delta = 0; // minor units, for the event log
      let walletMicros = 0; // what this call moves in / out of the wallet
      if (status === "failed") {
        if (prev && prev.status === "failed") return { already: true, invoice: { id: invoiceId, ...inv } };
        if (counted(prev)) {
          refunded -= prev.amount;
          delta = prev.amount;
          walletMicros = isTopUp ? prev.debited_micros ?? prev.amount * MICROS_PER_MINOR : 0;
        } else if (!prev && holdKey && holds[holdKey]) {
          walletMicros = holds[holdKey].micros || 0;
          delete holds[holdKey];
        }
        refunds[refundId] = { ...(prev || { amount: amountMinor || 0, at: iso(now), source }), status: "failed", failed_at: iso(now) };
      } else if (prev) {
        if (prev.status === "failed" || (REFUND_RANK[status] || 0) <= (REFUND_RANK[prev.status] || 0)) return { already: true, invoice: { id: invoiceId, ...inv } };
        refunds[refundId] = { ...prev, status };
      } else {
        let hk = holdKey && holds[holdKey] ? holdKey : null;
        if (!hk && amountMinor) hk = Object.keys(holds).find((k) => holds[k].amount === amountMinor) || null;
        const otherHolds = Object.entries(holds).filter(([k]) => k !== hk).reduce((sum, [, h]) => sum + (h.amount || 0), 0);
        const room = total - refunded - otherHolds;
        const amt = hk ? holds[hk].amount : Math.min(amountMinor ?? room, room);
        if (!(amt > 0)) return { ignored: "nothing_to_refund", invoice: { id: invoiceId, ...inv } };
        refunded += amt;
        delta = -amt;
        let debited = 0;
        let unrecovered = 0;
        if (hk) {
          debited = holds[hk].micros || 0;
          delete holds[hk];
        } else if (isTopUp) {
          const want = amt * MICROS_PER_MINOR;
          const balance = accSnap.exists ? accSnap.data().wallet?.balance_micros || 0 : 0;
          debited = Math.min(want, Math.max(balance, 0));
          unrecovered = want - debited;
          walletMicros = -debited;
        }
        refunds[refundId] = {
          amount: amt, status, reason: reason || null, source, at: iso(now), debited_micros: debited,
          ...(unrecovered ? { unrecovered_micros: unrecovered } : {}), ...(hk ? { hold: hk } : {}),
        };
      }
      const newStatus = total > 0 && refunded >= total ? "refunded" : refunded > 0 ? "partially_refunded" : "paid";
      const next = {
        ...inv, refunds, refund_holds: holds, refunded_cents: refunded, refunded_minor: refunded, status: newStatus, refund_count: Object.keys(refunds).length,
        refund_reason: reason || inv.refund_reason || null, refunded_at: iso(now),
      };
      tx.set(ref, next);
      if (walletMicros !== 0 && isTopUp && accSnap.exists) {
        const balance = (accSnap.data().wallet?.balance_micros || 0) + walletMicros;
        tx.set(accRef, { ...accSnap.data(), wallet: { ...(accSnap.data().wallet || {}), balance_micros: balance }, updated_at: iso(now) });
        tx.set(col("WalletTransaction").doc(`wtx_rf_${hashKey(refundId, status)}`), {
          account_key: inv.account_key, agency_id: inv.agency_id || null, type: "refund",
          description: walletMicros < 0 ? "Top-up refunded" : "Refund failed: balance restored", category: null, ref: `refund:${refundId}`,
          amount_micros: walletMicros, balance_after_micros: balance, created_at: iso(now),
        });
      }
      return { invoice: { id: invoiceId, ...next }, delta };
    });
    if (out.invoice && out.delta) {
      await emit(out.delta < 0 ? "charge.refunded" : "charge.refund_failed", { id: out.invoice.account_key, agency_id: out.invoice.agency_id }, { invoice: invoiceId, refund: refundId, amount_cents: Math.abs(out.delta), reason, source });
    }
    return out;
  }

  /**
   * An admin refund of a wallet top-up first HOLDS the money: in one transaction the wallet must still hold it, and it
   * is taken out before the provider is asked - so it cannot be spent and refunded at the same time.
   */
  async function placeRefundHold(invoiceId, holdKey, amountMinor) {
    const ref = col("BillingInvoice").doc(invoiceId);
    const now = clock();
    await db.runTransaction(async (tx) => {
      const s = await tx.get(ref);
      if (!s.exists) throw bad("Invoice not found.");
      const inv = s.data();
      const accRef = col("BillingAccount").doc(inv.account_key);
      const accSnap = await tx.get(accRef);
      if (!PAID.includes(inv.status)) throw precondition("Only paid invoices can be refunded.");
      const holds = { ...(inv.refund_holds || {}) };
      if (holds[holdKey]) throw new BillingError("aborted", "A refund of this invoice is already in progress.");
      const held = Object.values(holds).reduce((sum, h) => sum + (h.amount || 0), 0);
      if (amountMinor > dueOf(inv) - (inv.refunded_cents || 0) - held) throw precondition("This invoice has already been fully refunded.");
      const balance = accSnap.exists ? accSnap.data().wallet?.balance_micros || 0 : 0;
      const available = Math.floor(Math.max(balance, 0) / MICROS_PER_MINOR);
      if (amountMinor > available) throw precondition(`The wallet holds only ${fmtMoney(available, inv.currency || "usd")} of this top-up, so at most that can be refunded.`);
      const micros = amountMinor * MICROS_PER_MINOR;
      holds[holdKey] = { amount: amountMinor, micros, at: iso(now) };
      tx.set(ref, { ...inv, refund_holds: holds });
      tx.set(accRef, { ...accSnap.data(), wallet: { ...(accSnap.data().wallet || {}), balance_micros: balance - micros }, updated_at: iso(now) });
      tx.set(col("WalletTransaction").doc(`wtx_rfh_${hashKey(holdKey)}`), {
        account_key: inv.account_key, agency_id: inv.agency_id || null, type: "refund", description: "Top-up refunded", category: null,
        ref: `refund_hold:${holdKey}`, amount_micros: -micros, balance_after_micros: balance - micros, created_at: iso(now),
      });
    });
  }

  /** The provider did not refund: the held money goes back into the wallet (unless a refund already consumed it). */
  async function releaseRefundHold(invoiceId, holdKey) {
    const ref = col("BillingInvoice").doc(invoiceId);
    const now = clock();
    await db.runTransaction(async (tx) => {
      const s = await tx.get(ref);
      if (!s.exists) return;
      const inv = s.data();
      const hold = inv.refund_holds?.[holdKey];
      if (!hold) return;
      const accRef = col("BillingAccount").doc(inv.account_key);
      const accSnap = await tx.get(accRef);
      const holds = { ...inv.refund_holds };
      delete holds[holdKey];
      tx.set(ref, { ...inv, refund_holds: holds });
      if (!accSnap.exists) return;
      const balance = (accSnap.data().wallet?.balance_micros || 0) + (hold.micros || 0);
      tx.set(accRef, { ...accSnap.data(), wallet: { ...(accSnap.data().wallet || {}), balance_micros: balance }, updated_at: iso(now) });
      tx.set(col("WalletTransaction").doc(`wtx_rfr_${hashKey(holdKey)}`), {
        account_key: inv.account_key, agency_id: inv.agency_id || null, type: "refund", description: "Refund not made: balance restored", category: null,
        ref: `refund_release:${holdKey}`, amount_micros: hold.micros || 0, balance_after_micros: balance, created_at: iso(now),
      });
    });
  }

  /** Platform admin refund (B6: the provider is called with one object; a top-up refund is held from the wallet first). */
  async function refundSubscription(invoiceId, { amountCents = null, reason = "requested_by_customer" } = {}) {
    const snap = await col("BillingInvoice").doc(invoiceId).get();
    if (!snap.exists) throw bad("Invoice not found.");
    const inv = { id: snap.id, ...snap.data() };
    const total = dueOf(inv);
    if (inv.status === "refunded" || (inv.refunded_cents && inv.refunded_cents >= total)) {
      throw precondition("This invoice has already been fully refunded.");
    }
    if (inv.status !== "paid" && inv.status !== "partially_refunded") {
      throw precondition("Only paid invoices can be refunded.");
    }
    const alreadyRefunded = inv.refunded_cents || 0;
    const refundable = total - alreadyRefunded;
    if (refundable <= 0) throw precondition("This invoice has already been fully refunded.");
    const refundAmount = amountCents !== null && amountCents !== undefined ? Math.min(Math.max(Math.round(Number(amountCents)) || 0, 0), refundable) : refundable;
    if (refundAmount <= 0) throw bad("Refund amount must be greater than 0.");
    const n = (inv.refund_count || 0) + 1;
    if (inv.provider_charge_id) {
      const paidWith = inv.provider || null;
      if (paidWith && paidWith !== provider.name) throw precondition(`This invoice was paid through ${paidWith}; refund it there.`);
      if (!paidWith && !provider.capabilities.serverCardForm) throw precondition("This invoice was paid before the current payment provider was connected; refund it with the previous provider.");
    }
    // Top-up money that has already been spent cannot also be refunded: hold it in the same transaction as the check.
    const holdKey = inv.type === "wallet_topup" ? `rf_${invoiceId}_${n}` : null;
    if (holdKey) await placeRefundHold(invoiceId, holdKey, refundAmount);
    let r = { refundId: null, status: "succeeded" };
    if (inv.provider_charge_id) {
      try {
        r = await provider.refund({ paymentId: inv.provider_charge_id, amountMinor: refundAmount, idempotencyKey: `rf_${invoiceId}_${n}` });
      } catch (err) {
        if (holdKey) await releaseRefundHold(invoiceId, holdKey).catch((e) => console.error(`[billing] refund hold ${holdKey} not released:`, e.message));
        throw err;
      }
      if (r.status === "failed") {
        if (holdKey) await releaseRefundHold(invoiceId, holdKey);
        throw precondition("The payment provider could not refund this payment.");
      }
    }
    const refundId = r.refundId || `local_${invoiceId}_${n}`;
    const out = await recordRefund({ invoiceId, refundId, amountMinor: refundAmount, status: r.status === "pending" ? "pending" : "succeeded", reason, source: "admin", holdKey });
    return { ok: true, invoice_id: invoiceId, refunded_cents: refundAmount, refund_id: refundId, refund_status: r.status, status: out.invoice?.status || inv.status };
  }

  /**
   * A chargeback / dispute suspends the account (platform policy). With a provider dispute id it is recorded once,
   * however many dispute webhooks arrive; a second dispute keeps the status from before the first (C7).
   */
  async function recordChargeback(key, { chargeId = null, amountCents = 0, reason = "disputed", disputeId = null, invoiceId = null } = {}) {
    const acc = await ensureAccount(key);
    const now = clock();
    const ref = disputeId ? col("BillingDispute").doc(`${provider.name}_${disputeId}`) : col("BillingDispute").doc();
    if (disputeId) {
      const ex = await ref.get();
      if (ex.exists) return { ok: true, duplicate: true, dispute_id: ref.id, account: summarize(acc) };
    }
    const next = await patchAccount(key, (cur) => ({
      previous_status: cur.status === "suspended" ? cur.previous_status || null : cur.status,
      status: "suspended", suspended_at: now, suspension_reason: `chargeback_${reason}`,
    }));
    await ref.set({
      account_key: key, agency_id: acc.agency_id, charge_id: chargeId, amount_cents: amountCents, reason, status: "under_review",
      provider: disputeId ? provider.name : null, provider_dispute_id: disputeId, invoice_id: invoiceId, created_at: iso(now),
    });
    if (invoiceId) {
      const inv = await col("BillingInvoice").doc(invoiceId).get();
      if (inv.exists) await col("BillingInvoice").doc(invoiceId).set({ ...inv.data(), disputed: true, dispute_id: ref.id });
    }
    await emit("charge.dispute.created", next, { dispute_id: ref.id, charge_id: chargeId, amount_cents: amountCents, reason });
    return { ok: true, dispute_id: ref.id, account: summarize(next) };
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
    if (enabled === has) return { ok: true, account: await summaryOf(acc) };
    if (acc.scope !== "agency") throw precondition("Add-ons are available on agency accounts.");
    if (!["active", "trialing"].includes(acc.status)) throw precondition("Subscribe to a plan before adding add-ons.");
    const now = clock();
    if (enabled && acc.status === "active") {
      return withAccountLock(key, "addon", async () => {
        const cur = await getAccount(key);
        if (cur.addons?.[addonId]) return { ok: true, account: await summaryOf(cur) };
        const book = await bookFor(cur);
        const price = book.addon(addonId) * (cur.interval === "yearly" ? 12 : 1);
        const frac = core.prorate({ oldPrice: 0, newPrice: price, periodStart: cur.current_period_start, periodEnd: cur.current_period_end, now });
        const r = await chargeInvoice(cur, {
          id: invoiceIdFor("add", key, addonId, cur.current_period_start, cur.current_period_end, cur.updated_at),
          type: "addon", description: `Add-on: ${addon.name}`, lines: [{ description: `${addon.name} (prorated)`, amount_cents: frac.charge }],
          on_paid: { kind: "addon", addon_id: addonId }, on_failed: "void", session: "on", mode: "manual", now,
        });
        if (!r.ok) return notDone(r, { account: await summaryOf(cur, book) });
        return { ok: true, account: await summaryOf(r.account || (await getAccount(key)), book) };
      });
    }
    const next = await patchAccount(key, (cur) => {
      const addons = { ...(cur.addons || {}) };
      if (enabled) addons[addonId] = { added_at: iso(now) };
      else delete addons[addonId];
      return { addons };
    });
    await emit("customer.subscription.updated", next, { addon: addonId, enabled });
    return { ok: true, account: await summaryOf(next) };
  }

  // ------------------------------------------------------------ renewals ----
  function isDue(acc, now) {
    if (acc.status === "active" && acc.cancel_at_period_end && now >= acc.current_period_end) return true;
    if (acc.status === "trialing" && acc.trial_end && now >= acc.trial_end) return true;
    if ((acc.status === "active" || acc.status === "paused") && now >= acc.current_period_end) return true;
    return acc.status === "past_due" && (!acc.next_retry_at || now >= acc.next_retry_at);
  }

  /** The open (unpaid, payable) subscription invoice of an account, newest first. */
  async function findOpenRenewalInvoice(key) {
    return (await listInvoices(key)).find((i) => ["open", "requires_action"].includes(i.status) && ["subscription", "saas"].includes(i.type)) || null;
  }

  /** A charge attempt on an existing open invoice. */
  function attemptInvoice(acc, inv, { mode }) {
    return chargeInvoice(acc, { id: inv.id, type: inv.type, description: inv.description, lines: inv.lines || [], session: "off", mode });
  }

  const renewResult = async (key, r) => {
    if (r.ok) return { result: "paid", invoice: r.invoice?.id || null };
    const fresh = await getAccount(key);
    if (r.status === "pending") return { result: "pending", invoice: r.invoice?.id || null };
    if (r.status === "requires_action") return { result: fresh?.status || "past_due", requires_action: true, invoice: r.invoice?.id || null, failure: r.failure };
    return { result: fresh?.status || "past_due", failure: r.failure };
  };

  /** Attempts a renewal (or a dunning retry). Used by the scheduler and the sandbox. Holds the account lease. */
  async function renew(key, now = clock()) {
    if (!(await getAccount(key))) return { skipped: "no_account" };
    const leaseId = await claimAccount(key, "renew");
    if (!leaseId) return { skipped: "busy" };
    try {
      return await renewLocked(key, now);
    } finally {
      await releaseAccount(key, leaseId).catch((e) => console.warn(`[billing] lock release ${key}:`, e.message));
    }
  }

  async function renewLocked(key, now) {
    const acc = await getAccount(key);
    if (!acc) return { skipped: "no_account" };

    if (acc.status === "active" && acc.cancel_at_period_end && now >= acc.current_period_end) {
      const next = await patchAccount(key, { status: "canceled", canceled_at: now, terminated_at: now, cancel_at_period_end: false });
      await emit("customer.subscription.deleted", next, { reason: "period_end" });
      return { result: "canceled" };
    }

    const trialDue = acc.status === "trialing" && acc.trial_end && now >= acc.trial_end;
    const periodDue = (acc.status === "active" || acc.status === "paused") && now >= acc.current_period_end;
    const retryDue = acc.status === "past_due" && (!acc.next_retry_at || now >= acc.next_retry_at);
    if (!(trialDue || periodDue || retryDue)) return { skipped: "not_due" };

    if (retryDue) {
      const open = await findOpenRenewalInvoice(key);
      if (open) {
        if (!provider.configured) return { skipped: "provider_unavailable" };
        if (!chargesCurrency(acc)) return { skipped: "currency_unsupported" };
        // The customer is paying it in a checkout right now: don't race them with an automatic attempt.
        if (open.status === "requires_action" && open.checkout_started_at && now - Date.parse(open.checkout_started_at) < CHECKOUT_BUSY_MS) return { skipped: "checkout_in_progress" };
        return renewResult(key, await attemptInvoice(acc, open, { mode: "auto" }));
      }
    }

    if (trialDue && acc.plan_kind === "platform" && !acc.default_payment_method_id) {
      const next = await patchAccount(key, { status: "trial_expired", terminated_at: now });
      await emit("customer.subscription.trial_expired", next, {});
      return { result: "trial_expired" };
    }
    if (!provider.configured) return { skipped: "provider_unavailable" };
    if (!chargesCurrency(acc)) {
      // A mock-era USD account after the switch to Razorpay: never charged or dunned for the platform's provider change;
      // it keeps running until it is migrated (B17) or sets up a payment method (which moves a clean account to INR).
      warnOnce(`currency:${curOf(acc)}`, `[billing] renewals skipped for ${curOf(acc).toUpperCase()} accounts: ${provider.name} cannot charge them (migration needed).`);
      return { skipped: "currency_unsupported" };
    }
    if (trialDue) await emit("customer.subscription.trial_will_end", acc, {});

    const book = await bookFor(acc);
    const interval = acc.pause?.active ? "monthly" : acc.interval;
    const start = periodDue ? acc.current_period_end : now;
    const end = core.addPeriod(start, interval);
    // One invoice per period: what anchors it (period end, trial end) is fixed, so re-runs find the same invoice.
    const anchor = periodDue ? acc.current_period_end : trialDue ? acc.trial_end : acc.past_due_since || acc.current_period_end;
    const r = await chargeInvoice(acc, {
      id: invoiceIdFor("rn", key, anchor, interval, acc.plan_kind === "saas" ? acc.saas_plan_id : acc.plan_id),
      type: acc.plan_kind === "saas" ? "saas" : "subscription",
      description: acc.pause?.active ? "Account pause" : `${acc.plan_kind === "saas" ? acc.plan_name : core.getPlan(acc.plan_id)?.name} subscription`,
      lines: renewalLines(acc, book), period_start: start, period_end: end,
      on_paid: { kind: "renewal", period_start: start, period_end: end, interval },
      on_failed: "dunning", session: "off", mode: "auto", now,
    });
    return renewResult(key, r);
  }

  async function retryOpenInvoiceLocked(key, { mode = "manual" } = {}) {
    const acc = await getAccount(key);
    if (!acc) throw precondition("No billing account.");
    const open = await findOpenRenewalInvoice(key);
    if (!open) throw precondition("There is no unpaid invoice.");
    if (provider.capabilities.hostedCheckout && mode === "manual") {
      // The customer is here: pay now in a checkout (an automatic debit would land ~36 h later).
      const checkout = await openCheckout(acc, open);
      return { ok: false, status: "requires_action", requires_action: true, checkout, invoice: { ...open, status: "requires_action", checkout } };
    }
    if (!acc.default_payment_method_id) throw precondition("Add a payment method first.");
    const r = await attemptInvoice(acc, open, { mode });
    if (r.ok) return { ok: true };
    return notDone(r);
  }

  /** "Retry payment" button: pays the account's latest open invoice with the default card. */
  async function retryOpenInvoice(key) {
    return withAccountLock(key, "retry", () => retryOpenInvoiceLocked(key, { mode: "manual" }));
  }

  /**
   * Daily scheduler: pages through every account in a billable status, ordered by id, renewing the due ones (each
   * under its own lease, a few in parallel). Stops before `deadline` (epoch ms, wall clock) and returns a cursor to
   * resume from.
   */
  async function tick(now = clock(), { deadline = Infinity, pageSize = 200, cursor = null, concurrency = 4 } = {}) {
    const out = { checked: 0, results: [], complete: true, cursor: null };
    if (!provider.configured) {
      console.error(`[billing] renewals skipped: ${provider.problem || "the payment provider is not configured"}`);
      out.provider_unavailable = true;
    }
    const startAt = cursor && DUE_STATUSES.includes(cursor.status) ? DUE_STATUSES.indexOf(cursor.status) : 0;
    for (const status of DUE_STATUSES.slice(startAt)) {
      let after = cursor && cursor.status === status ? cursor.after || null : null;
      for (;;) {
        if (Date.now() > deadline) {
          out.complete = false;
          out.cursor = { status, after };
          return out;
        }
        let q = col("BillingAccount").where("status", "==", status).orderBy("__name__").limit(pageSize);
        if (after) q = q.startAfter(after);
        const snap = await q.get();
        const docs = snap.docs;
        for (let i = 0; i < docs.length; i += concurrency) {
          await Promise.all(docs.slice(i, i + concurrency).map(async (d) => {
            out.checked++;
            if (isDue({ id: d.id, ...d.data() }, now)) {
              const r = await renew(d.id, now).catch((e) => ({ error: e.message }));
              if (r && !r.skipped) out.results.push({ key: d.id, ...r });
            }
            // Time alone can lock an account (end of the 21-day grace period) without any write: re-mirror daily.
            await syncBillingLock(d.id).catch((e) => console.warn(`[billing] lock sync ${d.id}:`, e.message));
          }));
        }
        if (docs.length < pageSize) break;
        after = docs[docs.length - 1].id;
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

  async function assertTopUpAmount(acc, amount) {
    const cur = curOf(acc);
    const w = (await priceBook(cur)).wallet();
    if (!(Number.isSafeInteger(amount) && amount >= w.topupMin && amount <= w.topupMax)) {
      throw bad(`Top-up must be between ${fmtMoney(w.topupMin, cur)} and ${fmtMoney(w.topupMax, cur)}.`);
    }
  }

  /** A wallet top-up invoice: credited by applyPaymentOutcome when (and only when) the payment succeeds. */
  function topUpCharge(acc, { amountMinor, auto, invoiceId, pmId = null, session = "off", now }) {
    const label = auto ? "Wallet auto-recharge" : "Wallet top-up";
    return chargeInvoice(acc, {
      id: invoiceId, type: "wallet_topup", description: label, lines: [{ description: label, amount_cents: amountMinor }],
      on_paid: { kind: "wallet_credit", amount_micros: amountMinor * MICROS_PER_MINOR, tx_type: auto ? "auto_recharge" : "topup", tx_description: auto ? "Auto-recharge" : "Manual top-up" },
      on_failed: auto ? "auto_recharge" : "void", session, mode: auto ? "auto" : "manual", pmId, now,
    });
  }

  /** `top_up`: legacy saved-card top-up; with a hosted-checkout provider it returns a checkout instead. */
  async function topUp(key, { amountCents, paymentMethodId = null, auto = false }) {
    const acc = await ensureAccount(key);
    const amount = Math.round(Number(amountCents));
    await assertTopUpAmount(acc, amount);
    const now = clock();
    const r = await topUpCharge(acc, {
      amountMinor: amount, auto, invoiceId: invoiceIdFor("tu", key, crypto.randomUUID()), pmId: paymentMethodId,
      session: provider.capabilities.hostedCheckout ? "on" : "off", now,
    });
    if (r.ok) return { ok: true, balance_micros: r.account?.wallet?.balance_micros ?? (await getAccount(key)).wallet.balance_micros, invoice: r.invoice };
    return notDone(r);
  }

  /** top_up_start: `amount_minor` is the only client amount the server accepts (validated against the limits). */
  async function startTopUp(key, { amountMinor }) {
    if (!provider.capabilities.hostedCheckout) throw precondition("Top up with your saved card in this payment mode.");
    let acc = await ensureAccount(key);
    acc = await adoptProviderCurrency(acc);
    const amount = Number(amountMinor);
    if (!Number.isSafeInteger(amount)) throw bad("amount_minor must be a whole number of minor units (paise).");
    await assertTopUpAmount(acc, amount);
    const r = await topUpCharge(acc, { amountMinor: amount, auto: false, invoiceId: invoiceIdFor("tu", key, crypto.randomUUID()), session: "on", now: clock() });
    if (r.status !== "requires_action") throw precondition("Could not start the payment. Try again.");
    return { checkout: r.checkout, invoice_id: r.invoice.id };
  }

  async function completeTopUp(key, payload = {}) {
    const r = await completeCheckout(key, payload, "wallet_topup");
    return { status: r.status, wallet: walletView(await getAccount(key)), invoice_id: r.invoice?.id || null };
  }

  async function setAutoRecharge(key, { enabled, threshold_cents, amount_cents }) {
    const acc = await ensureAccount(key);
    const t = Math.round(Number(threshold_cents)); const a = Math.round(Number(amount_cents));
    const cur = curOf(acc);
    if (enabled) {
      const w = (await priceBook(cur)).wallet();
      if (!(a >= w.rechargeMin && a <= w.rechargeMax)) throw bad(`Recharge amount must be between ${fmtMoney(w.rechargeMin, cur)} and ${fmtMoney(w.rechargeMax, cur)}.`);
      if (!(t >= w.thresholdMin && t <= a)) throw bad(`Recharge threshold must be at least ${fmtMoney(w.thresholdMin, cur)} and not above the recharge amount.`);
      const limit = provider.capabilities.mandateAuthLimitMinor;
      if (limit && a > limit) throw bad(`Auto-recharge can add at most ${fmtMoney(limit, cur)} at a time: larger automatic debits need your approval each time (RBI rule).`);
      if (!acc.default_payment_method_id) throw precondition("Add a payment method to enable auto-recharge.");
    }
    const next = await patchAccount(key, (c) => ({
      wallet: { ...(c.wallet || {}), auto_recharge: { enabled: Boolean(enabled), threshold_cents: Number.isFinite(t) ? t : 1000, amount_cents: Number.isFinite(a) ? a : 2500 } },
      ...(enabled ? { auto_recharge_state: { ...(c.auto_recharge_state || {}), failures: 0, next_attempt_at: null } } : {}),
    }));
    return { ok: true, wallet: walletView(next) };
  }

  async function setWalletOptions(key, { block_on_empty }) {
    await ensureAccount(key);
    const next = await patchAccount(key, (c) => (typeof block_on_empty === "boolean" ? { wallet: { ...(c.wallet || {}), block_on_empty } } : {}));
    return { ok: true, wallet: walletView(next) };
  }

  async function adjustWallet(key, { amountMicros, description }) {
    await ensureAccount(key);
    const { balance } = await walletTx(key, Math.round(amountMicros), { type: "adjustment", description: description || "Manual adjustment" });
    return { ok: true, balance_micros: balance };
  }

  /**
   * Single-flight auto-recharge (B5): the account's `auto_recharge_state.pending_invoice` slot is claimed in a
   * transaction, so concurrent sends / usage events start at most one recharge. The charge goes through the same
   * pending-invoice -> applyPaymentOutcome path as everything else (async with Razorpay: credited on the webhook).
   */
  async function maybeAutoRecharge(key) {
    if (!provider.configured) return null; // this function cannot charge (e.g. no Razorpay secret here): the BillingAccount trigger does
    const acc = await getAccount(key);
    const ar = acc?.wallet?.auto_recharge;
    if (!ar?.enabled || !chargesCurrency(acc)) return null;
    if ((acc.wallet.balance_micros || 0) >= (Number(ar.threshold_cents) || 0) * MICROS_PER_MINOR) return null;
    const now = clock();
    const ref = col("BillingAccount").doc(key);
    const invoiceId = await db.runTransaction(async (tx) => {
      const s = await tx.get(ref);
      if (!s.exists) return null;
      const d = s.data();
      const st = d.auto_recharge_state || {};
      const prevSnap = st.pending_invoice ? await tx.get(col("BillingInvoice").doc(st.pending_invoice)) : null;
      const prev = prevSnap?.exists ? prevSnap.data() : null;
      const set = d.wallet?.auto_recharge;
      if (!set?.enabled || (d.wallet.balance_micros || 0) >= (Number(set.threshold_cents) || 0) * MICROS_PER_MINOR) return null;
      if (st.next_attempt_at && now < st.next_attempt_at) return null; // backing off after a failure
      if (set.last_failed_at && now - set.last_failed_at < AR_BACKOFF_MS[0]) return null; // legacy back-off field
      let id = null;
      if (st.pending_invoice) {
        // One recharge at a time. A slot left behind by an interrupted attempt is taken over; a payment the provider
        // is still processing (Razorpay debits ~36 h later) blocks for AR_PENDING_TTL_MS.
        const age = now - (st.pending_since || 0);
        const stale = !prev ? age >= LOCK_MS : prev.status !== "pending" ? true : prev.provider_charge_id ? age >= AR_PENDING_TTL_MS : age >= LOCK_MS;
        if (!stale) return null;
        if (prev && prev.status === "pending") id = st.pending_invoice; // re-drive the same attempt key: no second charge
      }
      id = id || invoiceIdFor("ar", key, now, crypto.randomUUID());
      tx.set(ref, { ...d, auto_recharge_state: { ...st, pending_invoice: id, pending_since: now } });
      return id;
    });
    if (!invoiceId) return null;
    try {
      const r = await topUpCharge({ ...acc }, { amountMinor: Number(ar.amount_cents), auto: true, invoiceId, now });
      if (r.ok) return { recharged: true };
      if (r.status === "pending") return { recharged: false, pending: true };
      return { recharged: false, error: r.failure?.message || "Auto-recharge failed." };
    } catch (err) {
      // An UNCERTAIN error (timeout / 5xx after the provider may already have created the payment) leaves the invoice
      // pending: keep the slot and that invoice, so the next run re-drives the SAME attempt key (the provider finds
      // the existing order / payment) instead of debiting again under a new invoice. Only a definite failure - the
      // charge never started (no invoice) or the invoice is no longer pending - frees the slot with a back-off.
      const left = await col("BillingInvoice").doc(invoiceId).get().catch(() => null);
      if (left?.exists && left.data().status === "pending") {
        await emit("wallet.auto_recharge_uncertain", acc, { invoice: invoiceId, error: err.message });
        return { recharged: false, pending: true, uncertain: true, error: err.message };
      }
      await db.runTransaction(async (tx) => {
        const s = await tx.get(ref);
        if (!s.exists) return;
        const r = rechargeFailedState({ id: key, ...s.data() }, invoiceId, err.message, now);
        if (r) tx.set(ref, strip(r.acc));
      }).catch(() => {});
      await emit("wallet.auto_recharge_failed", acc, { error: err.message });
      return { recharged: false, error: err.message };
    }
  }

  // ---------------------------------------------------- invoice payments ----
  /** invoice_pay_start: a Checkout for an open / approval-needed invoice. The amount comes from the invoice. */
  async function startInvoicePayment(key, invoiceId) {
    if (!provider.capabilities.hostedCheckout) throw precondition("Use Retry payment to pay this invoice with your saved card.");
    const acc = await ensureAccount(key);
    const snap = invoiceId ? await col("BillingInvoice").doc(String(invoiceId)).get() : null;
    if (!snap || !snap.exists || snap.data().account_key !== key) throw bad("Invoice not found.");
    const inv = { id: snap.id, ...snap.data() };
    if (PAID.includes(inv.status)) throw precondition("This invoice is already paid.");
    if (inv.status === "pending") throw precondition("A payment for this invoice is already in progress. Check again in a few minutes.");
    if (!["open", "requires_action"].includes(inv.status)) throw precondition("This invoice can no longer be paid.");
    if (!(dueOf(inv) > 0)) throw precondition("Nothing is due on this invoice.");
    const now = clock();
    if (onFailedOf(inv) !== "dunning" && now - Date.parse(inv.created_at || 0) > CHECKOUT_TTL_MS) {
      await db.runTransaction(async (tx) => {
        const s = await tx.get(col("BillingInvoice").doc(inv.id));
        if (s.exists && !PAID.includes(s.data().status)) tx.set(col("BillingInvoice").doc(inv.id), { ...s.data(), status: "void", checkout: null, failure_code: "expired", failure_message: "This payment request expired." });
      });
      throw precondition("This payment request has expired. Start again.");
    }
    if (inv.status === "requires_action" && inv.checkout && inv.checkout_started_at && now - Date.parse(inv.checkout_started_at) < CHECKOUT_TTL_MS) {
      return { checkout: inv.checkout, invoice_id: inv.id };
    }
    return { checkout: await openCheckout(acc, inv), invoice_id: inv.id };
  }

  async function completeInvoicePayment(key, payload = {}) {
    const r = await completeCheckout(key, payload, null);
    return { status: r.status, invoice: r.invoice };
  }

  /** Verifies a Checkout payment (signature, order, amount) and applies it. Idempotent with the webhook. */
  async function completeCheckout(key, payload = {}, expectType = null) {
    const orderId = String(payload.razorpay_order_id || "");
    const paymentId = String(payload.razorpay_payment_id || "");
    const signature = String(payload.razorpay_signature || "");
    if (!orderId || !paymentId || !signature) throw bad("razorpay_payment_id, razorpay_order_id and razorpay_signature are required.");
    const map = await col("BillingProviderOrder").doc(`${provider.name}_${orderId}`).get();
    if (!map.exists || map.data().account_key !== key || map.data().kind !== "checkout") throw bad("This payment was not found for this account.");
    const snap = await col("BillingInvoice").doc(map.data().reference).get();
    if (!snap.exists) throw bad("Invoice not found.");
    const inv = { id: snap.id, ...snap.data() };
    if (expectType && inv.type !== expectType) throw bad("This payment is not a wallet top-up.");
    if (PAID.includes(inv.status)) return { status: "succeeded", invoice: inv };
    const r = await provider.confirmOneTimePayment({ orderId, paymentId, signature, expectedAmountMinor: dueOf(inv), currency: inv.currency || "usd" });
    const out = await applyPaymentOutcome({
      reference: inv.id, status: r.status, paymentId: r.paymentId, orderId, amountMinor: r.status === "succeeded" ? r.amountMinor : null,
      currency: r.currency, failure: r.failureCode ? { code: r.failureCode, message: r.failureMessage } : null, channel: "checkout", source: "checkout",
    });
    const now = out.invoice || inv;
    return { status: PAID.includes(now.status) ? "succeeded" : r.status === "failed" ? "failed" : "pending", invoice: now };
  }

  // ------------------------------------------------------ provider events ----
  async function findInvoiceByPayment(paymentId) {
    if (!paymentId) return null;
    const snap = await col("BillingInvoice").where("provider_charge_id", "==", paymentId).limit(1).get();
    return snap.empty ? null : { id: snap.docs[0].id, ...snap.docs[0].data() };
  }

  /**
   * Applies one normalized provider event (providers/types.js NormalizedEvent). Every branch is idempotent by the
   * natural key of what it writes, so duplicate and out-of-order deliveries are safe. Invoices are found through the
   * order id we stored (BillingProviderOrder), never through client-editable notes.
   */
  async function processProviderEvent(evt) {
    switch (evt?.type) {
      case "payment.succeeded":
      case "payment.failed": {
        if (!evt.orderId) return { ignored: "no_order" };
        const map = await col("BillingProviderOrder").doc(`${evt.provider || provider.name}_${evt.orderId}`).get();
        if (!map.exists) return { ignored: "unknown_order" };
        const m = map.data();
        if (m.kind === "setup") {
          if (evt.type !== "payment.succeeded" || m.status === "completed") return { ignored: "setup" };
          const r = await completePaymentMethodSetup(m.account_key, { razorpay_order_id: evt.orderId, razorpay_payment_id: evt.paymentId }, { verified: true });
          return { applied: "setup_completed", payment_method: r.paymentMethod.id };
        }
        let status = evt.type === "payment.succeeded" ? "succeeded" : "failed";
        if (status === "failed" && evt.paymentId && typeof provider.fetchPayment === "function") {
          // Fetch-latest: a late success (UPI, bank retries) can follow a failure event.
          const latest = await provider.fetchPayment({ paymentId: evt.paymentId }).catch(() => null);
          if (latest?.status === "succeeded") status = "succeeded";
          else if (latest?.status === "pending") return { ignored: "still_pending" };
        }
        if (evt.reference && m.reference !== evt.reference && !String(evt.reference).startsWith(m.reference)) {
          console.warn(`[billing] ${evt.rawType} ${evt.paymentId}: payment notes point at another reference; using the stored order mapping.`);
        }
        const out = await applyPaymentOutcome({
          reference: m.reference, status, paymentId: evt.paymentId, orderId: evt.orderId,
          amountMinor: status === "succeeded" ? evt.amountMinor : null, currency: status === "succeeded" ? evt.currency : null,
          failure: evt.failure, channel: m.kind === "checkout" ? "checkout" : "off_session", source: "webhook",
        });
        return { applied: out.applied || null, ignored: out.ignored || null, already: out.already || null, reference: m.reference };
      }
      case "refund.succeeded":
      case "refund.failed": {
        const inv = await findInvoiceByPayment(evt.paymentId);
        if (!inv || !evt.refundId) return { ignored: "unknown_payment" };
        const out = await recordRefund({ invoiceId: inv.id, refundId: evt.refundId, amountMinor: evt.amountMinor, status: evt.type === "refund.succeeded" ? "succeeded" : "failed", source: "webhook" });
        return { applied: out.ignored ? null : "refund", ignored: out.ignored || null, already: out.already || null };
      }
      case "dispute.opened": {
        const inv = await findInvoiceByPayment(evt.paymentId);
        if (!inv || !evt.disputeId) return { ignored: "unknown_payment" };
        const ref = col("BillingDispute").doc(`${evt.provider || provider.name}_${evt.disputeId}`);
        const ex = await ref.get();
        if (ex.exists) {
          await ref.set({ ...ex.data(), provider_status: evt.disputeStatus || ex.data().provider_status || null, updated_at: iso(clock()) });
          return { already: "dispute" };
        }
        await recordChargeback(inv.account_key, { chargeId: evt.paymentId, amountCents: evt.amountMinor || 0, reason: evt.disputeReason || "disputed", disputeId: evt.disputeId, invoiceId: inv.id });
        return { applied: "dispute_opened" };
      }
      case "dispute.closed": {
        const ref = col("BillingDispute").doc(`${evt.provider || provider.name}_${evt.disputeId}`);
        const ex = await ref.get();
        const inv = await findInvoiceByPayment(evt.paymentId);
        const base = ex.exists ? ex.data() : { account_key: inv?.account_key || null, agency_id: inv?.agency_id || null, charge_id: evt.paymentId, amount_cents: evt.amountMinor || 0, reason: evt.disputeReason || "disputed", provider: evt.provider || provider.name, provider_dispute_id: evt.disputeId, invoice_id: inv?.id || null, created_at: iso(clock()) };
        if (base.status === evt.disputeStatus) return { already: "dispute_closed" };
        await ref.set({ ...base, status: evt.disputeStatus || "closed", closed_at: iso(clock()) });
        if (base.account_key) await emit("charge.dispute.closed", { id: base.account_key, agency_id: base.agency_id }, { dispute_id: ref.id, outcome: evt.disputeStatus || "closed" });
        return { applied: "dispute_closed" };
      }
      case "payment_method.active":
      case "payment_method.revoked": {
        if (!evt.tokenId) return { ignored: "no_token" };
        const snap = await col("BillingPaymentMethod").where("provider_id", "==", evt.tokenId).limit(5).get();
        let n = 0;
        for (const d of snap.docs) {
          const pm = d.data();
          if ((pm.provider || "") !== (evt.provider || provider.name)) continue;
          // cancelled / rejected are final: a late "confirmed" never re-activates them.
          if (evt.type === "payment_method.active" && ["cancelled", "rejected"].includes(pm.status_reason)) continue;
          const status = evt.type === "payment_method.active" ? "active" : "inactive";
          if (pm.status === status && pm.status_reason === evt.tokenStatus) continue;
          await col("BillingPaymentMethod").doc(d.id).set({ ...pm, status, status_reason: evt.tokenStatus || null, status_at: iso(clock()) });
          await emit("payment_method.updated", { id: pm.account_key, agency_id: null }, { payment_method: d.id, status, reason: evt.tokenStatus || null });
          n++;
        }
        return n ? { applied: "payment_method", updated: n } : { ignored: "no_change" };
      }
      default:
        return { ignored: "type" };
    }
  }

  // --------------------------------------------------------------- usage ----
  // Metering and wallet posting live in metering.js (B4); who pays the provider for an event in whoPays.js (D3).
  let policyCache = null;
  /** BillingConfig/usage_policy (owner-editable, server-only) over the D3 default: no platform-owned telephony. */
  async function usagePolicy() {
    if (policyCache && Date.now() - policyCache.at < PRICE_CACHE_MS) return policyCache.data;
    const snap = await col("BillingConfig").doc("usage_policy").get().catch(() => null);
    policyCache = { at: Date.now(), data: mergePolicy(snap?.exists ? snap.data() : null) };
    return policyCache.data;
  }

  /**
   * Which wallet pays a sub-account's usage. Rebilling (and its markup) is re-checked against the agency's plan on
   * every event, so a downgraded agency stops rebilling / marking up at once (audit 02-D13); a SaaS client follows its
   * plan's own rebilling setting when the agency's plan still allows rebilling.
   */
  async function payerFor(accountId) {
    const subSnap = await col("SubAccount").doc(accountId).get();
    const sub = subSnap.exists ? subSnap.data() : null;
    const agencyId = sub?.agency_id || null;
    if (!agencyId) return null;
    const agency = await ensureAccount(agencyKey(agencyId));
    const features = core.accessFor(agency, clock()).features || {};
    let rebill = Boolean(agency.rebilling?.enabled);
    let markupPercent = Number(agency.rebilling?.markup_percent) || 0;
    // A SaaS client follows its plan's own rebilling setting (SaaS Configurator > plan > Rebilling), if set.
    const subBilling = await getAccount(subKey(accountId));
    if (subBilling?.plan_kind === "saas" && subBilling.saas_plan_id) {
      const sp = await col("SaasPlan").doc(subBilling.saas_plan_id).get();
      const r = sp.exists ? sp.data().rebilling : null;
      if (r && typeof r.enabled === "boolean") { rebill = r.enabled; markupPercent = Number(r.markup_percent) || 0; }
    }
    if (!features.rebilling) rebill = false;
    if (!features.rebilling_markup) markupPercent = 0;
    if (!rebill) markupPercent = 0;
    return { agencyId, agency, sub, rebill, markupPercent, payKey: rebill ? subKey(accountId) : agencyKey(agencyId) };
  }

  /**
   * GoHighLevel wallet rules: sending stops at $0, and - when auto-recharge is on - also once the
   * balance drops below half of the recharge threshold (e.g. threshold $10 -> must stay above $5).
   * `need`: the cost of what is about to be sent (the wallet must cover it). An auto-recharge is attempted first.
   * Only applies to wallets that pause sending (block_on_empty, on by default; only the agency / platform can turn it off).
   * Returns { blocked, available } (available: what the wallet can still spend, Infinity when it never blocks).
   */
  async function walletState(key, need = 0) {
    let acc = await getAccount(key);
    if (!acc || acc.wallet?.block_on_empty === false) return { blocked: false, available: Infinity };
    const floor = (a) => {
      const ar = a.wallet.auto_recharge;
      return ar?.enabled ? Math.round((Number(ar.threshold_cents) || 0) * MICROS_PER_MINOR / 2) : 0;
    };
    const bal = (a) => a.wallet.balance_micros || 0;
    const low = (a) => bal(a) <= 0 || bal(a) < floor(a) || bal(a) < need;
    if (low(acc) && acc.wallet.auto_recharge?.enabled) {
      await maybeAutoRecharge(key);
      acc = await getAccount(key);
    }
    return { blocked: low(acc), available: Math.max(bal(acc) - floor(acc), 0) };
  }

  /** Agency billing access, including a platform-admin suspension of the Agency itself. */
  async function agencyAccess(agencyId, account = null) {
    const acc = account || (await ensureAccount(agencyKey(agencyId)));
    const ag = await col("Agency").doc(agencyId).get();
    const platformSuspended = ag.exists && ag.data().status === "suspended";
    return core.accessFor(acc, clock(), { platformSuspended });
  }

  /**
   * Throws a BillingError when sending must be paused: the agency or SaaS client is locked, the sub-account is paused
   * or waiting to be deleted, or - only when the platform pays the provider for `service` (whoPays.js) - a wallet that
   * pays for it is too low. Usage on the customer's own Twilio / SendGrid never waits on the wallet.
   *   wallet: false   lock checks only (a connected Gmail / Outlook mailbox, a BYO send)
   *   service         usage category about to be sent; omitted = the legacy "check the wallet" behaviour
   *   account         whose provider account carries it ("platform" | "customer" | null), see whoPays.js
   *   units           quantity about to be sent (the wallet must cover its cost)
   * Returns { billed, wallet_checked, available_micros, unit_micros } (used by hooks.js to bound its OK cache).
   */
  async function assertCanSend(accountId, { wallet = true, service = null, account = null, units = 1 } = {}) {
    const payer = await payerFor(accountId);
    if (!payer) return { billed: false, wallet_checked: false };
    const life = payer.sub?.lifecycle_status;
    if (life === "paused") throw precondition("This sub-account is paused, so sending is off. Your agency can resume it.");
    if (life === "pending_deletion") throw precondition("This sub-account is scheduled for deletion, so sending is off.");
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
    let billed = true;
    let need = 0;
    if (service) {
      billed = whoPays(service, { account, policy: await usagePolicy() }).billed;
      if (billed) need = (await usageBase(curOf(payer.agency), service, units)) || 0;
    }
    if (!wallet || !billed) return { billed, wallet_checked: false };
    const ag = await walletState(agencyKey(payer.agencyId), need);
    if (ag.blocked) {
      throw new BillingError("resource-exhausted", "Your agency wallet balance is too low, so sending is paused. Add funds in Settings → Billing → Wallet.");
    }
    let available = ag.available;
    let unit = Math.round(need / Math.max(Number(units) || 1, 1));
    if (payer.rebill) {
      await ensureAccount(subKey(accountId));
      const clientNeed = core.withMarkup(need, payer.markupPercent);
      const st = await walletState(subKey(accountId), clientNeed);
      if (st.blocked) {
        throw new BillingError("resource-exhausted", "Wallet balance is too low, so sending is paused. Add funds in Settings → Billing → Wallet.");
      }
      // The cache budget is bounded by the wallet that runs out first.
      const clientUnit = core.withMarkup(unit, payer.markupPercent);
      if (unit > 0 && clientUnit > 0 && st.available / clientUnit < available / unit) { available = st.available; unit = clientUnit; }
    }
    return { billed, wallet_checked: true, available_micros: available, unit_micros: unit };
  }

  /** Base usage cost in micros of the agency's currency, or null when that currency has no rate for it yet. */
  async function usageBase(currency, category, units) {
    if (currency === "usd") return core.usageCost(category, units);
    const rate = (await priceBook(currency)).usage(category);
    if (rate === null) return null;
    return Math.round(rate * Math.max(Number(units) || 0, 0));
  }

  const metering = createMetering({
    db, clock,
    deps: {
      BillingError, payerFor, ensureAccount, usageBase, usagePolicy, warnOnce, agencyKey, subKey, curOf,
      maybeAutoRecharge: (key) => maybeAutoRecharge(key),
    },
  });

  /**
   * Records one usage event after the fact (inbound, callbacks, a send that already went out). Idempotent per `ref`
   * (Twilio MessageSid, CallSid, "rec:<RecordingSid>", ...): UsageEvent create-if-absent + debits + earnings in one
   * transaction (metering.js). Charged only when the platform paid the provider (whoPays.js); otherwise metered with
   * charge 0. Rebilling ON -> the sub-account wallet pays base x (1 + markup), the agency wallet pays base and earns
   * the difference; OFF -> the agency wallet pays base.
   *   account   "platform" | "customer" | null: whose provider account carried it
   *   direction "inbound" | "outbound" (default by category); outbound never takes a blocking wallet below zero
   *   providerRef  the provider's id when `ref` is the sender's own origin key (a prepaid send being captured)
   */
  async function recordUsage({ accountId, category, units = 1, ref = null, meta = {}, account = null, direction = null, providerRef = null }) {
    return metering.post({ accountId, category, units, ref, meta, account, direction, providerRef }, { mode: "record" });
  }

  /**
   * Prepays an outbound send the platform pays for, BEFORE the provider is called (B10): lock checks, the GHL wallet
   * floor (with an auto-recharge first), then the charge itself in one transaction - refused (resource-exhausted)
   * when a wallet that pauses sending cannot cover it. Returns null when the customer pays the provider (nothing to
   * prepay; record the send afterwards), else { event_id, ref, ... }. Capture with recordUsage({ ref }) after the
   * send; voidUsage(ref) if the send failed. Idempotent per `originKey` (a retry of the same send is not charged
   * again; a voided one is charged again).
   */
  async function authorizeUsage({ accountId, category, units = 1, originKey, account = null, meta = {} }) {
    if (!originKey) throw bad("authorizeUsage needs an originKey.");
    const gate = await assertCanSend(accountId, { service: category, account, units });
    if (!gate.billed) return null;
    const r = await metering.post({ accountId, category, units, ref: originKey, meta, account, direction: "outbound" }, { mode: "authorize" });
    return { ...r, ref: originKey };
  }

  /** Gives a usage event's charge back (send failed, provider reported it failed, goodwill). Idempotent. */
  async function voidUsage(ref, { reason = "send_failed", accountId = null } = {}) {
    if (!ref) return { ignored: "no_ref" };
    return metering.voidEvent(metering.usageEventId(ref), { reason, accountId });
  }

  /**
   * A message the provider reports failed / undelivered: charge it back when the platform paid (audit 02-D15,
   * "charge only when the provider charges"); a BYO message is taken out of the usage totals.
   */
  async function refundFailedMessage(accountId, providerRef, status = "failed") {
    const ev = await metering.findByProviderRef(providerRef);
    if (!ev || ev.sub_account_id !== accountId) return { ignored: "unknown_message" };
    return metering.voidEvent(ev.id, { reason: `provider_${status}`, accountId });
  }

  /**
   * Outbound call gate, checked when Twilio asks the voice webhook what to dial (a token stays valid for an hour, so
   * the check at token issue alone is not enough). Lock checks always; when the platform pays for calls
   * (platform telephony on for call_outbound + platform-managed credentials) the paying wallets must afford a
   * minute, and the call gets Twilio's `timeLimit` = what they can afford (at most 4 hours). Returns
   * { time_limit_s: number | null }; throws a BillingError when the call must not start.
   */
  const MAX_CALL_SECONDS = 4 * 60 * 60;
  async function callGate(accountId, { account = null } = {}) {
    const gate = await assertCanSend(accountId, { service: "call_outbound", account, units: 1 });
    if (!gate.billed || !gate.wallet_checked) return { time_limit_s: null, billed: gate.billed };
    if (!(gate.unit_micros > 0) || gate.available_micros === Infinity) return { time_limit_s: MAX_CALL_SECONDS, billed: true };
    const minutes = Math.floor(gate.available_micros / gate.unit_micros);
    if (minutes < 1) throw new BillingError("resource-exhausted", "The wallet balance is too low for a call. Add funds in Settings → Billing → Wallet.");
    return { time_limit_s: Math.min(minutes * 60, MAX_CALL_SECONDS), billed: true };
  }

  /** Workflow premium actions (webhooks...) need the add-on, then are prepaid per execution (a retry is free). */
  async function meterPremiumAction(accountId, ref = null) {
    const sub = await col("SubAccount").doc(accountId).get();
    const agencyId = sub.exists ? sub.data().agency_id : null;
    if (!agencyId) return { skipped: "no_agency" };
    const access = await agencyAccess(agencyId);
    if (access.state === "restricted" || access.state === "setup_required") throw precondition("Your agency subscription is inactive.");
    if (!access.features.workflow_premium) {
      throw new BillingError("permission-denied", "Premium workflow actions need the Workflow Premium Actions add-on (Agency → Add-Ons).");
    }
    return authorizeUsage({ accountId, category: "workflow_premium", units: 1, originKey: ref || `premium:${crypto.randomUUID()}` });
  }

  /** Monthly usage: the legacy roll-up document plus its shards (metering.js), per month, newest first. */
  async function getUsage(agencyId, { periods = 6, accountId = null } = {}) {
    const out = [];
    const now = new Date(clock());
    for (let i = 0; i < periods; i++) {
      const d = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - i, 1));
      const key = core.periodKey(d.getTime());
      const id = `${agencyKey(agencyId)}_${key}`;
      const snaps = await Promise.all([id, ...Array.from({ length: ROLLUP_SHARDS }, (_, n) => `${id}_s${n}`)].map((x) => col("BillingUsage").doc(x).get()));
      let u = mergeUsageDocs(key, snaps.map((s) => (s.exists ? s.data() : null)));
      if (accountId) {
        // A sub-account sees what it was charged, never the agency's base cost.
        const a = u.by_account?.[accountId] || { units: 0, cost_micros: 0, by_category: {} };
        u = { period: key, total_micros: a.cost_micros, base_micros: a.cost_micros, by_category: a.by_category || {}, by_account: {} };
      }
      out.push({ period: key, total_micros: u.total_micros || 0, base_micros: u.base_micros || 0, by_category: u.by_category || {}, by_account: u.by_account || {} });
    }
    return out;
  }

  /** billingUsageSweep: queued postings, pending roll-ups, stale authorizations, then due auto-recharge retries. */
  async function sweepUsage({ deadline = Infinity } = {}) {
    const usage = await metering.sweep({ deadline });
    const recharge = { tried: 0 };
    const now = clock();
    // Razorpay: send functions cannot charge, and billingLockMirror starts a recharge only on a balance decrease, so a
    // wallet that stopped sending after a failed recharge would never retry. Retry once its back-off is over, and
    // re-drive an attempt left pending by an uncertain error (same attempt key, see maybeAutoRecharge).
    const due = await col("BillingAccount").where("auto_recharge_state.next_attempt_at", "<=", now).limit(200).get();
    const stale = await col("BillingAccount").where("auto_recharge_state.pending_since", "<=", now - LOCK_MS).limit(200).get();
    const keys = new Set([...due.docs, ...stale.docs].map((d) => d.id));
    for (const key of keys) {
      if (Date.now() > deadline) break;
      recharge.tried++;
      await maybeAutoRecharge(key).catch((err) => console.warn(`[billing] auto-recharge retry ${key}:`, err?.message));
    }
    return { usage, recharge };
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
    const saved = await patchAccount(acc.id, { saas_settings: next });
    await emit("saas.settings_updated", saved, next);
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
      // Whether THIS sub-account's own wallet pays its usage: the agency setting, or its SaaS plan's override (02-D14).
      result.agency_rebilling = Boolean((await payerFor(accountId).catch(() => null))?.rebill ?? agency.rebilling?.enabled);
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
  const walletView = (acc) => {
    const ar = acc.wallet?.auto_recharge || { enabled: false, threshold_cents: 1000, amount_cents: 2500 };
    const st = acc.auto_recharge_state || {};
    return {
      balance_micros: acc.wallet?.balance_micros || 0,
      currency: curOf(acc).toUpperCase(),
      auto_recharge: {
        ...ar,
        last_failed_at: st.last_failed_at ?? ar.last_failed_at ?? null,
        last_error: st.last_error ?? ar.last_error ?? null,
        failures: st.failures || 0,
        pending: Boolean(st.pending_invoice),
      },
      block_on_empty: Boolean(acc.wallet?.block_on_empty),
    };
  };

  /** Account view. Amounts are minor units of `currency`; pass a price book for non-USD accounts (summaryOf does). */
  function summarize(acc, book = null) {
    const now = clock();
    const cur = curOf(acc);
    const bk = book || (cur === "usd" ? USD_BOOK : null);
    const amountOrNull = (fn) => {
      if (!bk) return null;
      try { return fn(bk); } catch { return null; }
    };
    const plan = acc.plan_kind === "saas" ? null : core.getPlan(acc.plan_id);
    return {
      key: acc.id, scope: acc.scope, agency_id: acc.agency_id, customer_id: acc.customer_id,
      status: acc.status, plan_kind: acc.plan_kind, plan_id: acc.plan_id, plan_name: plan?.name || acc.plan_name || null,
      interval: acc.interval, currency: cur.toUpperCase(),
      price_cents: amountOrNull((b) => accountBasePrice(acc, b)), addons_cents: amountOrNull((b) => addonsTotal(acc, b)),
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
      pause_price_cents: amountOrNull((b) => b.pause()),
      saas_settings: acc.scope === "agency" ? { ...core.DEFAULT_SAAS_SETTINGS, ...(acc.saas_settings || {}) } : undefined,
      provider: providerInfo(provider, cur),
      created_at: acc.created_at,
    };
  }

  async function summaryOf(acc, book = null) {
    let bk = book;
    if (!bk) bk = await bookFor(acc).catch(() => null);
    return summarize(acc, bk);
  }

  async function listInvoices(key) {
    const snap = await col("BillingInvoice").where("account_key", "==", key).limit(300).get();
    return snap.docs.map((d) => ({ id: d.id, ...d.data() })).sort((a, b) => (a.created_at < b.created_at ? 1 : -1));
  }

  // Fields of a ledger row only the agency (and platform) may see: what the agency itself pays the platform.
  const AGENCY_COST_FIELDS = ["base_micros", "rebilled", "uncollected_micros", "event_id"];
  const ledgerRow = (d, hideAgencyCost) => {
    const row = { id: d.id, ...d.data() };
    if (hideAgencyCost) for (const f of AGENCY_COST_FIELDS) delete row[f];
    return row;
  };
  const encodeCursor = (row) => Buffer.from(JSON.stringify([row.created_at, row.id])).toString("base64url");
  function decodeCursor(cursor) {
    try {
      const [at, id] = JSON.parse(Buffer.from(String(cursor), "base64url").toString("utf8"));
      return typeof at === "string" && typeof id === "string" ? [at, id] : null;
    } catch { return null; }
  }

  /**
   * One page of an account's wallet ledger, newest first (ordered by created_at, then id - nothing dropped beyond any
   * row count). `cursor` = the previous page's next_cursor. `hideAgencyCost`: a sub-account viewer never sees the
   * agency's base cost (audit 02-D17).
   */
  async function listLedger(key, { limit = 100, cursor = null, hideAgencyCost = false } = {}) {
    const n = Math.min(Math.max(Math.round(Number(limit) || 100), 1), 500);
    let q = col("WalletTransaction").where("account_key", "==", key).orderBy("created_at", "desc").orderBy("__name__", "desc").limit(n + 1);
    const after = cursor ? decodeCursor(cursor) : null;
    if (cursor && !after) throw bad("Invalid page cursor.");
    if (after) q = q.startAfter(...after);
    const snap = await q.get();
    const rows = snap.docs.slice(0, n).map((d) => ledgerRow(d, hideAgencyCost));
    return { transactions: rows, next_cursor: snap.docs.length > n ? encodeCursor(rows[rows.length - 1]) : null };
  }

  async function listWalletTransactions(key, limit = 200, opts = {}) {
    return (await listLedger(key, { ...opts, limit })).transactions;
  }

  /** The whole ledger as CSV (amounts in currency units, newest first), up to `maxRows` rows. */
  async function exportLedgerCsv(key, { hideAgencyCost = false, maxRows = 20000 } = {}) {
    const acc = await getAccount(key);
    const currency = curOf(acc).toUpperCase();
    const esc = (v) => {
      const s = v === null || v === undefined ? "" : String(v);
      const safe = /^[=+\-@\t\r]/.test(s) && !/^-?\d/.test(s) ? `'${s}` : s; // no spreadsheet formulas
      return /[",\n\r]/.test(safe) ? `"${safe.replace(/"/g, '""')}"` : safe;
    };
    const money = (m) => (Number(m || 0) / core.MICROS_PER_USD).toFixed(6);
    const header = ["date", "type", "description", "category", "units", "amount", "balance_after", "currency", "reference", ...(hideAgencyCost ? [] : ["base_cost"])];
    const lines = [header.join(",")];
    let cursor = null;
    let rows = 0;
    let truncated = false;
    for (;;) {
      const page = await listLedger(key, { limit: 500, cursor, hideAgencyCost });
      for (const t of page.transactions) {
        if (rows >= maxRows) { truncated = true; break; }
        lines.push([t.created_at, t.type, t.description, t.category, t.units, money(t.amount_micros), money(t.balance_after_micros), currency, t.ref,
          ...(hideAgencyCost ? [] : [t.base_micros !== undefined ? money(t.base_micros) : ""])].map(esc).join(","));
        rows++;
      }
      if (truncated || !page.next_cursor) break;
      cursor = page.next_cursor;
    }
    return { csv: `${lines.join("\n")}\n`, rows, truncated, filename: `wallet-${key}-${new Date(clock()).toISOString().slice(0, 10)}.csv` };
  }

  async function listEvents(agencyId, limit = 30) {
    const snap = await col("BillingEvent").where("agency_id", "==", agencyId).limit(500).get();
    return snap.docs.map((d) => ({ id: d.id, ...d.data() })).sort((a, b) => (a.created_at < b.created_at ? 1 : -1)).slice(0, limit);
  }

  async function getOverview(key) {
    const acc = await ensureAccount(key);
    const [methods, invoices] = await Promise.all([listPaymentMethods(key), listInvoices(key)]);
    // Old card fields (provider_id, behavior, ...) stay for the legacy card UI; the pmView shape is added on top.
    const paymentMethods = methods.map(({ email: _e, contact: _c, customer_id: _cu, ...pm }) => ({ ...pm, ...pmView(pm.id, pm) }));
    return { account: await summaryOf(acc), payment_methods: paymentMethods, invoices: invoices.slice(0, 50) };
  }

  async function updateBillingDetails(key, details) {
    await ensureAccount(key);
    const s = (v, n = 200) => String(v ?? "").trim().slice(0, n);
    const email = s(details.email);
    if (email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) throw bad("Enter a valid billing email.");
    const billingDetails = {
      name: s(details.name), email, phone: s(details.phone, 40), tax_id: s(details.tax_id, 40),
      address: {
        line1: s(details.address?.line1), city: s(details.address?.city, 80), state: s(details.address?.state, 80),
        postal_code: s(details.address?.postal_code, 20), country: s(details.address?.country, 2).toUpperCase(),
      },
    };
    await patchAccount(key, { billing_details: billingDetails });
    return { ok: true, billing_details: billingDetails };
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
    const rebilling = { enabled: Boolean(enabled), markup_percent: m };
    const next = await patchAccount(key, { rebilling });
    await emit("rebilling.updated", next, rebilling);
    return { ok: true, rebilling };
  }

  // ---------------------------------------------------- Stripe "Connect" ----
  async function connectStripe(key, { businessName } = {}) {
    const acc = await ensureAccount(key);
    // Sub-account Payments keeps its simulated test-mode connection; agency SaaS needs a provider that can connect.
    const create = provider.createConnectAccount || (key.startsWith("sub_") ? require("./provider").mock.createConnectAccount : null);
    if (!create) throw precondition(`Connecting a payout account for SaaS mode is not available with ${provider.name} yet.`);
    const created = await create({ email: acc.billing_details?.email, businessName });
    const stripeConnect = {
      connected: true, account_id: created.id, charges_enabled: created.charges_enabled,
      payouts_enabled: created.payouts_enabled, livemode: false, business_name: businessName || acc.billing_details?.name || "",
      connected_at: iso(clock()),
    };
    const next = await patchAccount(key, { stripe_connect: stripeConnect });
    await emit("account.application.authorized", next, { account: created.id });
    return { ok: true, stripe_connect: stripeConnect };
  }

  /** Live Stripe Connect OAuth finished (payments callback): store the agency's connected Standard account. */
  async function completeStripeConnect(key, info = {}) {
    const acc = await ensureAccount(key);
    const stripeConnect = {
      connected: true, account_id: info.account_id, charges_enabled: Boolean(info.charges_enabled), payouts_enabled: Boolean(info.payouts_enabled),
      livemode: Boolean(info.livemode), business_name: info.business_name || acc.billing_details?.name || "", connected_at: iso(clock()), connected_by: info.connected_by || null,
    };
    const next = await patchAccount(key, { stripe_connect: stripeConnect });
    await emit("account.application.authorized", next, { account: info.account_id });
    return { ok: true, stripe_connect: stripeConnect };
  }

  async function disconnectStripe(key) {
    await ensureAccount(key);
    const next = await patchAccount(key, { stripe_connect: { connected: false } });
    await emit("account.application.deauthorized", next, {});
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
    const withCard = await getAccount(key);
    if (!withCard.default_payment_method_id && (p.trial_days === 0 || p.setup_fee_cents > 0)) throw precondition("A payment method is required.");

    const now = clock();
    const price = interval === "yearly" ? p.price_yearly_cents : p.price_monthly_cents;
    const fresh = await patchAccount(key, {
      plan_kind: "saas", plan_id: planId, plan_name: p.name, saas_plan_id: planId, price_cents: price, interval,
      cancel_at_period_end: false, attempt_count: 0, next_retry_at: null, canceled_at: null,
    });
    const trialEnd = now + p.trial_days * core.DAY;
    const startPatch = p.trial_days > 0
      ? { status: "trialing", trial_end: trialEnd, current_period_start: now, current_period_end: trialEnd }
      : { status: "active", trial_end: null, current_period_start: now, current_period_end: core.addPeriod(now, interval) };
    // GHL: the one-time setup fee is charged at sign-up even when the plan starts with a free trial.
    const lines = p.trial_days > 0
      ? (p.setup_fee_cents > 0 ? [{ description: "One-time setup fee", amount_cents: p.setup_fee_cents }] : [])
      : [{ description: `${p.name} (${interval})`, amount_cents: price }, ...(p.setup_fee_cents > 0 ? [{ description: "One-time setup fee", amount_cents: p.setup_fee_cents }] : [])];
    let invoice = null;
    let status = startPatch.status;
    if (lines.length) {
      const r = await withAccountLock(key, "saas_start", () => chargeInvoice(fresh, {
        id: invoiceIdFor("sc", key, planId, interval, fresh.updated_at), type: "saas",
        description: p.trial_days > 0 ? `${p.name} setup fee` : `${p.name} subscription`, lines,
        period_start: startPatch.current_period_start, period_end: startPatch.current_period_end,
        on_paid: { kind: "plan", patch: startPatch }, on_failed: "void", session: "off", mode: "manual", now,
      }));
      if (!r.ok) {
        throw precondition(r.status === "failed" ? r.failure?.message || "Payment failed." : "The client's first payment needs their approval; SaaS sign-up is not available with this payment provider yet.");
      }
      invoice = r.invoice;
      status = r.account?.status || status;
    } else {
      await patchAccount(key, startPatch);
    }
    const subRef = await col("SaasSubscription").add({
      agency_id: agencyId, sub_account_id: accountId, saas_plan_id: planId, plan_name: p.name, interval,
      price_cents: price, status, created_at: iso(now),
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
      const r = await withAccountLock(key, "retry", () => retryOpenInvoiceLocked(key, { mode: "manual" }));
      if (!r.ok) return r;
    } else if (["canceled", "expired"].includes(acc.status)) {
      const r = await withAccountLock(key, "saas_reactivate", async () => {
        const cur = await getAccount(key);
        const now = clock();
        const end = core.addPeriod(now, cur.interval);
        return chargeInvoice(cur, {
          id: invoiceIdFor("sr", key, cur.canceled_at, cur.updated_at), type: "saas",
          description: `${cur.plan_name || "Plan"} subscription (reactivated)`,
          lines: [{ description: `${cur.plan_name || "Plan"} (${cur.interval})`, amount_cents: Number(cur.price_cents) || 0 }],
          period_start: now, period_end: end,
          on_paid: { kind: "plan", clear_lock: true, patch: { current_period_start: now, current_period_end: end, status: "active" }, event: "customer.subscription.resumed", event_data: { saas: true } },
          on_failed: "void", session: "on", mode: "manual", now,
        });
      });
      if (!r.ok) return notDone(r);
    } else if (acc.status === "active" && acc.cancel_at_period_end) {
      await patchAccount(key, { cancel_at_period_end: false });
    } else {
      throw precondition("This subscription is already active.");
    }
    await syncSaasSubscriptionStatus(accountId);
    return { ok: true, account: await summaryOf(await getAccount(key)) };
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

  // ------------------------------------------------- legacy Stripe webhook ----
  /** Old-style dunning on a whole account object (legacy Stripe webhook only). Caller saves. */
  async function markPaymentFailed(acc, failure, now) {
    const d = dunningState(acc, failure, now);
    Object.assign(acc, d.acc);
    for (const [type, data] of d.events) await emit(type, acc, data);
    if (d.effects.length) await runEffects(d.effects, acc);
  }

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
    // provider
    provider,
    // accounts
    getAccount, ensureAccount, getOverview, summarize, summaryOf, updateBillingDetails, priceBook,
    // cards / payment methods
    listPaymentMethods, addPaymentMethod, setDefaultPaymentMethod, removePaymentMethod, getCardExpirationAlert,
    startPaymentMethodSetup, completePaymentMethodSetup,
    // subscription
    startTrial, foundingOffer, previewPlanChange, subscribe, cancelSubscription, adminCancelSubscription, pauseSubscription, resumeSubscription, refundSubscription, recordChargeback, setAddon, renew, retryOpenInvoice, tick,
    // payments (one outcome path for sync charges, checkouts and webhooks)
    applyPaymentOutcome, processProviderEvent, recordRefund, startInvoicePayment, completeInvoicePayment,
    // wallet & usage
    topUp, startTopUp, completeTopUp, setAutoRecharge, setWalletOptions, adjustWallet, listWalletTransactions, listLedger, exportLedgerCsv, maybeAutoRecharge,
    assertCanSend, recordUsage, authorizeUsage, voidUsage, refundFailedMessage, callGate, meterPremiumAction, getUsage, setRebilling, payerFor,
    usagePolicy, sweepUsage, metering,
    // plan access
    getAccess, agencyAccess, syncBillingLock, completeStripeConnect, countAgency, assertActiveAgency, assertFeature, assertWithinLimit, assertSubAccountModule, createSubAccount,
    // lifecycle
    lifecycle: lc, saasSettings, setSaasSettings, reactivateSaasClient, selfCancelSaasClient,
    // api keys
    createApiKey, listApiKeys, revokeApiKey,
    // webhooks (legacy Stripe)
    processWebhookEvent,
    // lists
    listInvoices, listEvents, emit,
    // connect
    connectStripe, disconnectStripe,
    // saas
    listSaasPlans, saveSaasPlan, deleteSaasPlan, createSaasClient, listSaasSubscriptions, saasStats, saasSubscriptionAction,
    // internals other modules reuse
    _chargeInvoice: chargeInvoice, _saveAccount: saveAccount, _patchAccount: patchAccount,
  };
}

module.exports = { createBillingService, BillingError, invoiceIdFor, fmtMoney };
