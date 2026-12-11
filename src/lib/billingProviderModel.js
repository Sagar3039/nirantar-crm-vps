/**
 * What the billing screens show for each payment provider and payment state, as plain functions (no React, no DOM)
 * so every rule is unit-tested (tests/razorpay-billing.test.js).
 *
 * Provider comes from the billing callable's `summary` action:
 *   provider: { name: "razorpay" | "stripe" | "mock", keyId, currency, live }
 * Razorpay accounts pay through Razorpay Checkout (AutoPay mandates, top-ups, invoice payments); Stripe and the mock
 * provider keep the card form exactly as before.
 *
 * Indian e-mandate rules the copy explains (docs/billing/research/india-payments-tax-memo.md):
 *  - an automatic debit above ₹15,000 needs the customer to approve it (so it comes back as "requires_action")
 *  - the bank sends a notice at least 24 hours before each automatic debit, and the customer can skip it
 *  - some payments settle later (bank confirmation, webhook), so a charge can be "pending"
 */
import { formatMoney, normalizeCurrency, toMinor } from "./money.js";
import { isCheckoutError } from "./razorpayCheckout.js";

import { lt } from "./libText.js";
export const AFA_LIMIT_MINOR_INR = 1500000; // ₹15,000: largest automatic debit without the customer approving it
export const PRE_DEBIT_NOTICE_HOURS = 24;
export const PENDING_MESSAGE = "Payment processing — we'll update this when your bank confirms.";
export const NETWORK_MESSAGE = "We couldn't reach our server. Check your internet connection and try again.";
const PREPARE_FAILED = "The payment couldn't be prepared. Try again in a moment.";

/* ---------------------------------------------------------------- provider */

/**
 * The provider a screen works with. `raw` is summary.provider; without it (older server) the catalog's payment_mode
 * decides between Stripe and the mock, which is what the screens did before, and `known` is false.
 */
export function normalizeProvider(raw, catalog) {
  if (raw && typeof raw === "object" && raw.name) {
    const name = String(raw.name).toLowerCase();
    return {
      name,
      keyId: raw.keyId || raw.key_id || null,
      currency: normalizeCurrency(raw.currency, name === "razorpay" ? "INR" : "USD"),
      live: raw.live === true,
      known: true,
    };
  }
  const stripe = catalog?.payment_mode === "stripe";
  return { name: stripe ? "stripe" : "mock", keyId: null, currency: normalizeCurrency(catalog?.currency), live: stripe, known: false };
}

export const isRazorpay = (provider) => provider?.name === "razorpay";

/** summary.provider (the contract), tolerating it on overview or nested in summary.account. */
export const providerFrom = (summary, overview) => overview?.provider || summary?.provider || summary?.account?.provider || null;

/** Currency of an amount: the record's own > the account's > the provider's > USD. */
export function billingCurrency({ provider, account, record } = {}) {
  return normalizeCurrency(record?.currency || account?.currency || provider?.currency, "USD");
}

/** Plan and add-on prices come from the catalog: its currency if it says, otherwise the account's. */
export function catalogCurrency(catalog, provider) {
  return normalizeCurrency(catalog?.currency || provider?.currency, "USD");
}

/** "Payments are in test mode" note: only when the server says so (no guessing for older servers). */
export function testModeNotice(provider) {
  if (!provider?.known || provider.live || isManual(provider)) return null; // bank transfers are real money
  return isRazorpay(provider)
    ? {
      title: lt("billingProvider.test_mode.title", {}, "Payments are in test mode"),
      body: lt("billingProvider.test_mode.razorpay", {}, "Razorpay is in test mode, so no real money moves. Use Razorpay's test cards or test UPI IDs; nothing you pay here charges a real account."),
    }
    : {
      title: lt("billingProvider.test_mode.title", {}, "Payments are in test mode"),
      body: lt("billingProvider.test_mode.other", {}, "No real money moves. Payments here are simulated and never charge a real card."),
    };
}

const NOT_SWITCHED_ON = {
  reason: "Online payments aren't switched on for this account yet.",
  help: "Your platform admin needs to finish the Razorpay setup; there is nothing to change on your side.",
};
/** "manual": invoices are paid by bank transfer, so there is no card form or checkout to open. */
const BANK_TRANSFER_ONLY = {
  reason: "Paying online isn't available yet.",
  help: "Open Customer Support and ask us how to pay. We add the money to your wallet, or mark your invoice as paid, when it arrives.",
};
const isManual = (provider) => provider?.name === "manual";
const adminOnly = (what, requestKey) => ({
  reason: `Only billing admins can ${what}.`,
  help: "Whoever manages billing for this account can do it, or you can ask them.",
  requestKey,
});

/* ----------------------------------------------------------- payment methods */

/**
 * The "add a payment method" control.
 *   flow    "razorpay" (AutoPay mandate in Razorpay Checkout) | "card" (card form: Stripe Elements or mock)
 *   locked  null, or { reason, help, requestKey? } -> render a LockedButton (visible, explains why)
 */
export function paymentSetupUi(provider, { canManage = true } = {}) {
  const razorpay = isRazorpay(provider);
  const base = razorpay
    ? {
      flow: "razorpay",
      addLabel: "Set Up AutoPay",
      panelDesc: "Your default method pays your subscription, add-ons and wallet recharges. Set up a card, UPI AutoPay or a netbanking eMandate in Razorpay's secure window.",
      emptyTitle: "No AutoPay set up yet",
      emptyDesc: "Set up AutoPay to subscribe, recharge your wallet automatically and pay renewals without re-entering details.",
      showAutopayExplainer: true,
    }
    : isManual(provider) ? {
      flow: "manual",
      addLabel: null,
      panelDesc: lt("billingProvider.manual.desc", {}, "You don't need a card. We send you an invoice, and you pay it by bank transfer."),
      emptyTitle: lt("billingProvider.manual.title", {}, "No card needed"),
      emptyDesc: lt("billingProvider.manual.body", {}, "Your invoices are in the Invoices tab. Open Customer Support and ask us how to pay one."),
      showAutopayExplainer: false,
    } : {
      flow: "card",
      addLabel: "Add Card",
      panelDesc: "Your default card pays for your subscription, add-ons and wallet top-ups.",
      emptyTitle: "No payment method on file",
      emptyDesc: "Add a card to subscribe, top up your wallet or turn on auto-recharge.",
      showAutopayExplainer: false,
    };
  let locked = null;
  if (!canManage) locked = adminOnly("change payment methods", "billing:payment_methods");
  else if (razorpay && provider.known && !provider.keyId) locked = NOT_SWITCHED_ON;
  else if (isManual(provider)) locked = BANK_TRANSFER_ONLY;
  return { ...base, locked };
}

/** Same lock rules for anything that opens Razorpay Checkout (top-up, Pay Now). */
export function checkoutLock(provider, { canManage = true } = {}) {
  if (!canManage) return adminOnly("make payments for this account", "billing:pay");
  if (isRazorpay(provider) && provider.known && !provider.keyId) return NOT_SWITCHED_ON;
  if (isManual(provider)) return BANK_TRANSFER_ONLY;
  return null;
}

/** The AutoPay explainer shown next to every mandate control. */
export function autopayExplainer() {
  const limit = formatMoney(AFA_LIMIT_MINOR_INR, "INR", "en-IN", { trimZeros: true });
  return {
    title: lt("billingProvider.autopay.title", {}, "How AutoPay works"),
    points: [
      "Renewals and wallet recharges are charged automatically to the method you approve here.",
      `Your bank or UPI app sends you a notice at least ${PRE_DEBIT_NOTICE_HOURS} hours before each automatic debit, and you can skip a debit from that notice.`,
      `Debits above ${limit} need your approval each time. When that happens, the invoice shows a Pay Now button.`,
    ],
  };
}

const CARD_TYPES = new Set(["card", "credit", "debit", "credit_card", "debit_card", "prepaid"]);
const MANDATE_TYPES = new Set(["emandate", "e_mandate", "nach", "enach", "netbanking", "bank_account", "bank"]);
const PENDING_METHOD = new Set(["pending", "initiated", "created", "confirming", "authorized"]);
const DEAD_METHOD = new Set(["rejected", "failed", "cancelled", "canceled", "paused", "halted", "expired"]);

const cap = (s) => String(s || "").replace(/(^|[\s_-])([a-z])/g, (m, a, b) => `${a}${b.toUpperCase()}`).replace(/_/g, " ");

function expiryText(m) {
  if (m.exp_month && m.exp_year) return `Expires ${String(m.exp_month).padStart(2, "0")}/${m.exp_year}`;
  const raw = m.expires_at ?? m.expire_at ?? m.expiry ?? null;
  if (raw == null || raw === "") return null;
  const ms = typeof raw === "number" ? (raw < 1e12 ? raw * 1000 : raw) : Date.parse(raw);
  if (!Number.isFinite(ms)) return null;
  return `Valid until ${new Date(ms).toLocaleDateString("en-US", { month: "short", year: "numeric", timeZone: "UTC" })}`;
}

/**
 * One saved payment method for display. Tolerates Stripe/mock cards ({ brand, last4, exp_month, exp_year }) and
 * Razorpay methods ({ type: card|upi|emandate, label, max_amount(_minor), expires_at, status, vpa, bank }).
 *   -> { kind, badge, title, detail, label, status: "active" | "pending" | "inactive", maxAmountMinor }
 */
export function describePaymentMethod(m, currency = "INR") {
  if (!m) return null;
  const rawType = String(m.type || m.method || "").toLowerCase();
  const kind = CARD_TYPES.has(rawType) || (!rawType && m.last4) ? "card"
    : rawType === "upi" || (!rawType && m.vpa) ? "upi"
      : MANDATE_TYPES.has(rawType) ? "emandate" : "other";
  const label = String(m.label || m.display_label || m.display || "").trim();
  const brand = cap(m.brand || m.network || "");
  let title;
  if (kind === "card") title = m.last4 ? `${brand || "Card"} •••• ${m.last4}` : label || "Card";
  else if (kind === "upi") title = label && /upi/i.test(label) ? label : `UPI AutoPay · ${m.vpa || label || "UPI"}`;
  else if (kind === "emandate") {
    const bank = [m.bank_name || m.bank || "", m.last4 ? `••${m.last4}` : ""].filter(Boolean).join(" ");
    title = label && /mandate|nach/i.test(label) ? label : `Netbanking eMandate · ${label || bank || "Bank account"}`;
  } else title = label || "Payment method";

  const max = Number(m.max_amount_minor ?? m.max_amount ?? m.max_amount_cents);
  const maxAmountMinor = Number.isFinite(max) && max > 0 ? max : null;
  const maxText = maxAmountMinor ? `up to ${formatMoney(maxAmountMinor, m.currency || currency, undefined, { trimZeros: true })} per debit` : null;
  const status = PENDING_METHOD.has(String(m.status || "").toLowerCase()) ? "pending"
    : DEAD_METHOD.has(String(m.status || "").toLowerCase()) ? "inactive" : "active";
  const detail = [
    maxText ? maxText.charAt(0).toUpperCase() + maxText.slice(1) : null,
    expiryText(m),
    m.name && kind === "card" ? m.name : null,
  ].filter(Boolean).join(" · ");
  const badge = kind === "card" ? (m.brand || m.network || "card") : kind === "upi" ? "UPI" : kind === "emandate" ? "Bank" : "Pay";
  return { kind, badge, title, detail, label: [title, maxText].filter(Boolean).join(" · "), status, maxAmountMinor };
}

/* ------------------------------------------------------------------ invoices */

const PAYABLE = new Set(["open", "failed", "requires_action", "past_due", "uncollectible"]);
const PROCESSING = new Set(["pending", "processing"]);

export const isInvoiceProcessing = (inv) => PROCESSING.has(String(inv?.status || ""));

/**
 * The action on an invoice row.
 *   -> { action: "pay_now" | "retry" | null, label, processing, note, locked }
 * Razorpay: open / failed / requires_action invoices are paid in Checkout ("Pay Now"); pending ones show
 * "processing". Stripe/mock: unchanged (open subscription or SaaS invoices get "Retry Payment").
 */
export function invoiceActions(inv, provider, { canPay = true } = {}) {
  const status = String(inv?.status || "");
  const none = { action: null, label: null, processing: false, note: null, locked: null };
  if (!inv) return none;
  if (isRazorpay(provider)) {
    if (PROCESSING.has(status)) return { ...none, processing: true, note: PENDING_MESSAGE };
    const amount = Number(inv.total_cents ?? inv.amount_minor ?? inv.amount_due ?? 0);
    if (!PAYABLE.has(status) || !(amount > 0)) return none;
    return {
      action: "pay_now",
      label: lt("billingProvider.invoice_actions.pay_now", {}, "Pay Now"),
      processing: false,
      note: status === "requires_action"
        ? "Your bank needs you to approve this payment because it is above the automatic limit."
        : inv.failure_message || null,
      locked: checkoutLock(provider, { canManage: canPay }),
    };
  }
  // Nothing to retry without a card: say how to pay instead.
  if (isManual(provider)) return PAYABLE.has(status) ? { ...none, action: "how_to_pay", label: lt("billingProvider.invoice_actions.how_to_pay", {}, "How to Pay"), locked: BANK_TRANSFER_ONLY } : none;
  if (status === "open" && ["subscription", "saas"].includes(inv.type)) {
    return { ...none, action: "retry", label: lt("billingProvider.invoice_actions.retry", {}, "Retry Payment"), note: inv.failure_message || null, locked: canPay ? null : adminOnly("retry payments", "billing:pay") };
  }
  return none;
}

/** The invoices filter: "Open" covers everything still owed or in flight. */
export function invoiceMatchesFilter(inv, filter) {
  if (filter === "all") return true;
  const s = String(inv?.status || "");
  if (filter === "open") return s === "open" || PAYABLE.has(s) || PROCESSING.has(s);
  return s === filter;
}

/** Newest invoice the account can pay now in Checkout (for "Pay Now" on the plan's past-due notice). */
export function payableInvoice(invoices, provider) {
  if (!isRazorpay(provider)) return null;
  const list = [...(invoices || [])].sort((a, b) => (String(a.created_at) < String(b.created_at) ? 1 : -1));
  return list.find((inv) => invoiceActions(inv, provider).action === "pay_now") || null;
}

/* ----------------------------------------------------------- charge outcomes */

/**
 * What a charge result means for the person.
 *   -> { kind: "succeeded" | "pending" | "requires_action" | "failed", message, invoiceId }
 * Results without a status (Stripe/mock) are successes: those calls throw when the charge fails.
 * An unknown status is shown as pending - never as a success or a failure we cannot vouch for.
 */
export function chargeOutcome(result) {
  const status = String(result?.status || result?.payment?.status || result?.invoice?.status || "").toLowerCase();
  const invoiceId = result?.invoice?.id || result?.invoice_id || null;
  if (!status) return { kind: "succeeded", message: null, invoiceId };
  if (["succeeded", "paid", "captured", "active", "ok"].includes(status)) return { kind: "succeeded", message: null, invoiceId };
  if (status === "requires_action") {
    return { kind: "requires_action", message: "Your bank needs you to approve this payment. Complete it in Razorpay to finish.", invoiceId };
  }
  if (["failed", "declined", "void", "canceled", "cancelled"].includes(status)) {
    const why = result?.failure_message || result?.invoice?.failure_message || result?.error?.description || result?.message;
    return { kind: "failed", message: why ? String(why) : "The payment didn't go through. Try again or use another payment method.", invoiceId };
  }
  return { kind: "pending", message: PENDING_MESSAGE, invoiceId };
}

/**
 * The answer of a billing action that may charge (pause, reactivate, add-ons, retry, SaaS reactivation). Razorpay can
 * answer, instead of throwing:
 *   { ok: false, status: "requires_action", checkout, invoice }   the customer pays the invoice in Razorpay Checkout
 *   { ok: false, status: "pending", invoice }                      the bank is still processing it
 * A completed action carries no `status` (Stripe, mock and older servers answer exactly as before), so it is a success
 * whatever else it holds.
 *   -> chargeOutcome's { kind, message, invoiceId }
 */
export function actionOutcome(res) {
  if (!res || typeof res !== "object" || (!res.status && res.ok !== false)) return { kind: "succeeded", message: null, invoiceId: null };
  return chargeOutcome(res);
}

/**
 * Whether the invoice an action left "pending" is still processing: yes until the invoice list shows it settled
 * (an invoice the list does not have yet still counts as processing).
 */
export function stillProcessing(pendingInvoice, invoices) {
  if (!pendingInvoice) return false;
  const cur = pendingInvoice.id ? (invoices || []).find((i) => i.id === pendingInvoice.id) : null;
  return cur ? isInvoiceProcessing(cur) : true;
}

/**
 * Idempotency key for one submission: a double click or a retry after a network error sends the same key, so the
 * server applies it once. crypto.randomUUID needs a secure context (https or localhost); getRandomValues does not.
 */
export function newRequestId(cryptoImpl = globalThis.crypto) {
  if (typeof cryptoImpl?.randomUUID === "function") return cryptoImpl.randomUUID();
  const b = new Uint8Array(16);
  if (typeof cryptoImpl?.getRandomValues === "function") cryptoImpl.getRandomValues(b);
  else for (let i = 0; i < b.length; i++) b[i] = Math.floor(Math.random() * 256);
  b[6] = (b[6] & 0x0f) | 0x40; // version 4
  b[8] = (b[8] & 0x3f) | 0x80; // RFC 4122 variant
  const h = [...b].map((x) => x.toString(16).padStart(2, "0")).join("");
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20)}`;
}

/* ------------------------------------------------ platform admin adjustments */

export const ADJUST_REASON_MIN = 3;
export const ADJUST_REASON_MAX = 500;
/** Wallet balances are micros (millionths of the major unit): 1 minor unit = 10,000 micros. */
export const MICROS_PER_MINOR = 10000;

/**
 * The platform admin's "Adjust balance" form -> what to send, or what is still missing.
 *   form      { kind: "wallet" | "credit", direction: "add" | "remove", amount: "250.50" (major units), reason }
 *   balances  { walletMinor, creditMinor } current balances in minor units (omit when unknown)
 *   -> { amountMinor: signed integer (negative for Remove) | null, reason: trimmed, blockers: [plain sentences], valid }
 */
export function adjustmentDraft({ kind, direction, amount, reason } = {}, currency = "USD", balances = {}) {
  const blockers = [];
  const typed = String(amount ?? "").trim();
  const minor = typed ? toMinor(typed, currency) : NaN;
  const amountOk = Number.isSafeInteger(minor) && minor > 0;
  if (!typed) blockers.push("Enter an amount.");
  else if (!amountOk) blockers.push("Enter an amount above zero, like 500 or 500.50.");
  const why = String(reason ?? "").trim();
  if (!why) blockers.push("Add a reason.");
  else if (why.length < ADJUST_REASON_MIN) blockers.push(`The reason needs at least ${ADJUST_REASON_MIN} characters.`);
  else if (why.length > ADJUST_REASON_MAX) blockers.push(`Shorten the reason to ${ADJUST_REASON_MAX} characters or fewer.`);
  const known = kind === "credit" ? balances.creditMinor : balances.walletMinor;
  const current = known == null ? NaN : Number(known);
  if (amountOk && direction === "remove" && Number.isFinite(current) && minor > current) {
    const what = kind === "credit" ? "account credit" : "wallet balance";
    blockers.push(`That would take the ${what} below zero. You can remove up to ${formatMoney(Math.max(current, 0), currency)}.`);
  }
  return { amountMinor: amountOk ? (direction === "remove" ? -minor : minor) : null, reason: why, blockers, valid: blockers.length === 0 };
}

/** Errors from the callable that mean "could not reach the server" (worth a retry, not a business refusal). */
export function isNetworkError(err) {
  const code = String(err?.code || "").replace(/^functions\//, "");
  if (["unavailable", "deadline-exceeded", "internal", "unknown", "cancelled"].includes(code)) return true;
  return /network|failed to fetch|load failed|offline|timed? ?out/i.test(String(err?.message || ""));
}

/** Plain-language message for any error in a payment flow; null when nothing should be said (closed the window). */
export function paymentErrorMessage(err) {
  if (!err) return null;
  if (isCheckoutError(err, "dismissed")) return null;
  if (isCheckoutError(err)) return err.message;
  if (isNetworkError(err)) return NETWORK_MESSAGE;
  return err.message || "Something went wrong. Please try again.";
}

/**
 * The whole Checkout round trip, without React:
 *   start()          -> server: { checkout }                (e.g. top_up_start)
 *   open(checkout)   -> Razorpay: { razorpay_payment_id, razorpay_order_id, razorpay_signature }
 *   complete(resp)   -> server verifies and records         (e.g. top_up_complete)
 * Resolves (never rejects) with one of:
 *   { kind: "dismissed" }                                   closed the window: say nothing
 *   { kind: "error", stage, message, error }                 nothing was paid (start / checkout failed)
 *   { kind: "pending", message }                             paid in Razorpay but not confirmed yet
 *   { kind: "completed", result }                            the server's answer (see chargeOutcome)
 * If Razorpay took the payment but the server could not be reached, the result is "pending", not an error:
 * the payment webhook finishes it.
 */
export async function runCheckoutFlow({ start, open, complete, onStage = () => {} }) {
  onStage("starting");
  let started;
  try {
    started = await start();
  } catch (error) {
    return { kind: "error", stage: "start", message: paymentErrorMessage(error) || PREPARE_FAILED, error };
  }
  if (!started?.checkout) return { kind: "error", stage: "start", message: PREPARE_FAILED, error: null };

  onStage("paying");
  let response;
  try {
    response = await open(started.checkout);
  } catch (error) {
    if (isCheckoutError(error, "dismissed")) return { kind: "dismissed" };
    return { kind: "error", stage: "checkout", message: paymentErrorMessage(error), error };
  }

  onStage("confirming");
  try {
    return { kind: "completed", result: await complete(response) };
  } catch (error) {
    if (isNetworkError(error)) {
      return { kind: "pending", message: `${PENDING_MESSAGE} If it doesn't show within a few minutes, refresh this page.`, error };
    }
    return { kind: "error", stage: "complete", message: paymentErrorMessage(error), error };
  }
}

/* ------------------------------------------------------------------- wallet */

/**
 * Top-up presets and limits in minor units of the account currency. `limits` = the server's catalog.prices.wallet
 * ({ topup_min, topup_max }, set by the owner in BillingConfig/prices): the server checks every top-up against them, so
 * the dialog uses the same numbers. USD keeps the code limits; another currency without limits is `unavailable`.
 */
export function topUpOptions(currency, limits = null) {
  const lim = limits && Number.isFinite(Number(limits.topup_min)) && Number.isFinite(Number(limits.topup_max)) && Number(limits.topup_min) <= Number(limits.topup_max)
    ? { min: Number(limits.topup_min), max: Number(limits.topup_max) } : null;
  const within = (presets, min, max) => {
    const inside = presets.filter((p) => p >= min && p <= max);
    return inside.length ? inside : [min];
  };
  if (normalizeCurrency(currency) === "INR") {
    if (!lim) return { presets: [], min: null, max: null, defaultMinor: null, unavailable: true };
    const presets = within([50000, 100000, 250000, 500000], lim.min, lim.max);
    return { presets, min: lim.min, max: lim.max, defaultMinor: presets.includes(100000) ? 100000 : presets[0] };
  }
  const min = lim?.min ?? 500;
  const max = lim?.max ?? 500000;
  const presets = within([1000, 2500, 5000, 10000], min, max);
  return { presets, min, max, defaultMinor: presets.includes(2500) ? 2500 : presets[0] };
}

/** The amount picked in the top-up dialog: a preset, or the typed custom amount. -> { minor, error } */
export function topUpAmount({ preset, custom }, currency, limits = null) {
  const { min, max, unavailable } = topUpOptions(currency, limits);
  if (unavailable) return { minor: null, error: `Top-up limits in ${normalizeCurrency(currency)} are not set yet. Contact support.` };
  const typed = String(custom ?? "").trim();
  const minor = typed ? toMinor(typed, currency) : Number(preset);
  const range = `${formatMoney(min, currency, undefined, { trimZeros: true })} and ${formatMoney(max, currency, undefined, { trimZeros: true })}`;
  if (!Number.isFinite(minor) || minor <= 0) return { minor: null, error: typed ? `Enter an amount between ${range}.` : null };
  if (minor < min) return { minor, error: `The minimum top-up is ${formatMoney(min, currency, undefined, { trimZeros: true })}.` };
  if (minor > max) return { minor, error: `The maximum top-up is ${formatMoney(max, currency, undefined, { trimZeros: true })}.` };
  return { minor, error: null };
}

/**
 * Has a pending top-up (paid in Razorpay, waiting for the bank) been credited? Only its own ledger row counts - the
 * row's ref is the top-up invoice id (or, without one, a top-up row of exactly that amount made after it started). A
 * usage debit that moves the balance in the meantime is not a credit.
 */
export function topUpCredited(pending, transactions = []) {
  if (!pending) return false;
  return (transactions || []).some((t) => t && ["topup", "auto_recharge"].includes(t.type) && (pending.invoiceId
    ? t.ref === pending.invoiceId
    : Number(t.amount_micros) === Number(pending.minor) * MICROS_PER_MINOR && Date.parse(t.created_at || 0) >= (pending.since || 0) - 60000));
}

/**
 * Who pays for each usage type (catalog.usage_billing from the server, billing/whoPays.js), in plain words; null when
 * the wallet pays. Usage on the customer's own Twilio / email account is billed by that provider, not the wallet.
 */
export function usageBillingNote(kind) {
  if (kind === "own_provider") return "Billed by your own Twilio account, not the wallet";
  if (kind === "wallet_when_platform_email") return "Wallet only when sent with the platform's email service";
  if (kind === "wallet_when_platform_numbers") return "Wallet only on platform-provided numbers";
  return null;
}

/** Plain-language hints under the auto-recharge settings (Razorpay: e-mandate rules). */
export function autoRechargeHints(provider, { amountMinor } = {}) {
  if (!isRazorpay(provider)) return [];
  const limit = formatMoney(AFA_LIMIT_MINOR_INR, "INR", "en-IN", { trimZeros: true });
  const hints = [
    `Recharges use your AutoPay. Your bank notifies you ${PRE_DEBIT_NOTICE_HOURS} hours before each one, so set the threshold to cover at least 2 days of usage.`,
  ];
  if (normalizeCurrency(provider.currency) === "INR" && Number(amountMinor) > AFA_LIMIT_MINOR_INR) {
    hints.push(`Recharges above ${limit} can't run automatically: you'd have to approve each one. Choose ${limit} or less.`);
  }
  return hints;
}
