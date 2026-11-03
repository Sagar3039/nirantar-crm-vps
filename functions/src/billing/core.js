/**
 * Billing core - PURE functions only (no Firestore, no network).
 *
 * Units:
 *   - Subscription / invoice amounts  : integer CENTS
 *   - Wallet balances and usage costs : integer MICRO-DOLLARS (1 USD = 1_000_000)
 *     (SMS costs fractions of a cent, so cents are not precise enough.)
 *
 * Everything here is deterministic so it can be unit tested without a DB.
 */

const MICROS_PER_CENT = 10000;
const MICROS_PER_USD = 1000000;
const centsToMicros = (c) => Math.round(Number(c) || 0) * MICROS_PER_CENT;
const microsToCents = (m) => Math.round((Number(m) || 0) / MICROS_PER_CENT);

const TRIAL_DAYS = 14;
const DEFAULT_TRIAL_PLAN = "unlimited";
const DUNNING_MAX_ATTEMPTS = 3;
const DUNNING_RETRY_DAYS = [3, 5, 7]; // days after each failed attempt
const YEARLY_DISCOUNT_MONTHS = 2; // pay 10 months, get 12

/** Every sub-account module that can be switched on/off by plan. */
const MODULES = [
  "conversations", "calendars", "contacts", "opportunities", "payments", "phone_system", "recordings",
  "marketing", "automation", "sites", "reputation", "reporting", "media_storage",
  "memberships", "app_marketplace", "ai_agents",
];
const STARTER_MODULES = [
  "conversations", "calendars", "contacts", "opportunities", "payments", "phone_system", "recordings",
  "marketing", "automation", "sites", "reputation", "reporting", "media_storage",
];
const UNLIMITED_MODULES = [...STARTER_MODULES, "memberships", "app_marketplace"];
const PRO_MODULES = [...UNLIMITED_MODULES, "ai_agents"];

/** Agency plans (GoHighLevel-style three-tier catalog). Platform admin editable later. */
const PLANS = [
  {
    id: "starter",
    name: "Starter",
    tagline: "Everything you need to run one business",
    price_monthly: 9700,
    price_yearly: 97000,
    limits: { sub_accounts: 3, users: -1, contacts: -1 }, // GHL: Starter = up to 3 sub-accounts; users & contacts unlimited on every plan
    modules: STARTER_MODULES,
    features: {
      white_label: false, api_access: false, saas_mode: false, snapshots: false,
      rebilling: false, rebilling_markup: false, unlimited_sub_accounts: false, priority_support: false,
    },
  },
  {
    id: "unlimited",
    name: "Unlimited",
    tagline: "Unlimited sub-accounts for growing agencies",
    price_monthly: 29700,
    price_yearly: 297000,
    limits: { sub_accounts: -1, users: -1, contacts: -1 }, // -1 = unlimited
    modules: UNLIMITED_MODULES,
    features: {
      white_label: true, api_access: true, saas_mode: false, snapshots: true,
      rebilling: true, rebilling_markup: false, unlimited_sub_accounts: true, priority_support: false, // GHL: rebilling WITHOUT markup on Unlimited
    },
  },
  {
    id: "agency_pro",
    name: "Agency Pro",
    tagline: "SaaS mode, rebilling and full white-label",
    price_monthly: 49700,
    price_yearly: 497000,
    limits: { sub_accounts: -1, users: -1, contacts: -1 },
    modules: PRO_MODULES,
    features: {
      white_label: true, api_access: true, saas_mode: true, rebilling_markup: true, snapshots: true,
      rebilling: true, unlimited_sub_accounts: true, priority_support: true,
    },
  },
];

/** Monthly add-ons billed with the subscription. */
const ADDONS = [
  { id: "workflow_premium", name: "Workflow Premium Actions", desc: "Webhooks, custom code and external AI actions inside workflows", price_monthly: 1000 },
  { id: "advanced_reporting", name: "Advanced Reporting", desc: "Attribution, call and campaign reports with exports", price_monthly: 2900 },
  { id: "conversation_ai", name: "Conversation AI", desc: "AI bot that answers SMS, WhatsApp and web chat", price_monthly: 9900 },
  { id: "white_label_app", name: "White-Label Mobile App", desc: "Custom branded mobile app for your clients", price_monthly: 49700 },
  { id: "extra_storage", name: "Extra Media Storage (100 GB)", desc: "Additional file and recording storage", price_monthly: 1500 },
  { id: "dedicated_numbers", name: "Dedicated Phone Numbers Pack", desc: "10 extra provisioned phone numbers", price_monthly: 1000 },
];

/** Usage rate card. cost = units * micros. Platform admin can override per agency later. */
const RATE_CARD = {
  // LC Phone / LC Email published US rates (HighLevel help center). WhatsApp & AI are placeholders.
  sms_outbound: { label: "SMS (outbound)", unit: "segment", micros: 7900 },
  sms_inbound: { label: "SMS (inbound)", unit: "segment", micros: 7900 },
  mms_outbound: { label: "MMS (outbound)", unit: "segment", micros: 20000 },
  mms_inbound: { label: "MMS (inbound)", unit: "segment", micros: 10000 },
  whatsapp: { label: "WhatsApp message", unit: "message", micros: 5000 },
  call_outbound: { label: "Calls (outbound, incl. client minutes)", unit: "minute", micros: 18000 },
  call_inbound: { label: "Calls (inbound)", unit: "minute", micros: 8500 },
  call_recording: { label: "Call recording", unit: "minute", micros: 2500 },
  call_transcription: { label: "Call transcription", unit: "minute", micros: 24000 },
  email: { label: "Email (LC Email)", unit: "email", micros: 675 },
  workflow_premium: { label: "Workflow premium action", unit: "execution", micros: 10000 },
  ai_agent: { label: "Conversation AI message", unit: "message", micros: 20000 },
};

/** Modules an agency can switch on/off for a SaaS plan. */
const SAAS_FEATURES = [
  "conversations", "calendars", "contacts", "opportunities", "payments", "ai_agents",
  "marketing", "automation", "sites", "memberships", "media_storage", "reputation", "reporting",
];

const getPlan = (id) => PLANS.find((p) => p.id === id) || null;
const getAddon = (id) => ADDONS.find((a) => a.id === id) || null;
const planPrice = (plan, interval) => (interval === "yearly" ? plan.price_yearly : plan.price_monthly);

// ---------------------------------------------------------------- time ----
const DAY = 86400000;
function addPeriod(fromMs, interval) {
  const d = new Date(fromMs);
  if (interval === "yearly") d.setUTCFullYear(d.getUTCFullYear() + 1);
  else d.setUTCMonth(d.getUTCMonth() + 1);
  return d.getTime();
}
const periodKey = (ms) => {
  const d = new Date(ms);
  return `${d.getUTCFullYear()}${String(d.getUTCMonth() + 1).padStart(2, "0")}`;
};

// --------------------------------------------------------------- cards ----
const digitsOnly = (s) => String(s || "").replace(/\D/g, "");

function luhnValid(num) {
  const d = digitsOnly(num);
  if (d.length < 12 || d.length > 19) return false;
  let sum = 0;
  let dbl = false;
  for (let i = d.length - 1; i >= 0; i--) {
    let n = Number(d[i]);
    if (dbl) { n *= 2; if (n > 9) n -= 9; }
    sum += n;
    dbl = !dbl;
  }
  return sum % 10 === 0;
}

function cardBrand(num) {
  const d = digitsOnly(num);
  if (/^4/.test(d)) return "visa";
  if (/^(5[1-5]|2[2-7])/.test(d)) return "mastercard";
  if (/^3[47]/.test(d)) return "amex";
  if (/^(6011|65|64[4-9])/.test(d)) return "discover";
  if (/^35/.test(d)) return "jcb";
  if (/^(60|65|81|82|508)/.test(d)) return "rupay";
  return "card";
}

/** Stripe-style test cards that force a specific outcome. */
const TEST_CARDS = {
  "4242424242424242": { behavior: "ok", note: "Succeeds" },
  "5555555555554444": { behavior: "ok", note: "Succeeds (Mastercard)" },
  "378282246310005": { behavior: "ok", note: "Succeeds (Amex)" },
  "4000000000000002": { behavior: "declined", note: "Always declined" },
  "4000000000009995": { behavior: "insufficient_funds", note: "Saves, then fails with insufficient funds" },
  "4000000000000069": { behavior: "expired", note: "Declined: expired card" },
  "4000000000000127": { behavior: "cvc", note: "Declined: incorrect CVC" },
  "4000000000000341": { behavior: "fail_on_charge", note: "Saves OK, every charge fails" },
};

const FAILURES = {
  declined: { code: "card_declined", message: "Your card was declined." },
  insufficient_funds: { code: "insufficient_funds", message: "Your card has insufficient funds." },
  expired: { code: "expired_card", message: "Your card has expired." },
  cvc: { code: "incorrect_cvc", message: "Your card's security code is incorrect." },
  fail_on_charge: { code: "card_declined", message: "Your card was declined." },
};

/** Returns { ok, error? , card? }. Never returns/stores the full card number. */
function validateCard({ number, exp_month, exp_year, cvc, name }, now = Date.now()) {
  const num = digitsOnly(number);
  if (!luhnValid(num)) return { ok: false, error: "Your card number is invalid." };
  const m = Number(exp_month);
  let y = Number(exp_year);
  if (!(m >= 1 && m <= 12)) return { ok: false, error: "Your card's expiration month is invalid." };
  if (y < 100) y += 2000;
  const d = new Date(now);
  if (y < d.getUTCFullYear() || (y === d.getUTCFullYear() && m < d.getUTCMonth() + 1)) {
    return { ok: false, error: "Your card has expired." };
  }
  const brand = cardBrand(num);
  const cvcLen = brand === "amex" ? 4 : 3;
  if (!new RegExp(`^\\d{${cvcLen}}$`).test(String(cvc || ""))) {
    return { ok: false, error: "Your card's security code is invalid." };
  }
  const behavior = TEST_CARDS[num]?.behavior || "ok";
  return {
    ok: true,
    card: { brand, last4: num.slice(-4), exp_month: m, exp_year: y, name: String(name || "").trim(), behavior },
  };
}

/** Which behaviours are rejected while *saving* the card (vs. when charging it). */
const REJECT_AT_ATTACH = new Set(["declined", "expired", "cvc"]);
const attachFailure = (behavior) => (REJECT_AT_ATTACH.has(behavior) ? FAILURES[behavior] : null);

/** Outcome of charging a saved card. */
function chargeOutcome(behavior) {
  if (!behavior || behavior === "ok") return { ok: true };
  return { ok: false, ...(FAILURES[behavior] || FAILURES.declined) };
}

// ------------------------------------------------------------ proration ----
/**
 * Immediate plan change with proration (Stripe "create_prorations" behaviour).
 * unused part of the old price is credited, remaining part of the new price charged.
 */
function prorate({ oldPrice, newPrice, periodStart, periodEnd, now }) {
  const total = Math.max(periodEnd - periodStart, 1);
  const remaining = Math.min(Math.max(periodEnd - now, 0), total);
  const frac = remaining / total;
  const credit = Math.round(oldPrice * frac);
  const charge = Math.round(newPrice * frac);
  return { credit, charge, net: charge - credit, fraction: frac };
}

/** Subscription price for an account given catalog / SaaS price snapshot. */
function accountBasePrice(account) {
  if (account.plan_kind === "saas") return Number(account.price_cents) || 0;
  const plan = getPlan(account.plan_id);
  return plan ? planPrice(plan, account.interval) : 0;
}

// ---------------------------------------------------------------- usage ----
function usageCost(category, units) {
  const rate = RATE_CARD[category];
  if (!rate) throw new Error(`Unknown usage category: ${category}`);
  return Math.round(rate.micros * Math.max(Number(units) || 0, 0));
}

const smsSegments = (text) => {
  const s = String(text || "");
  if (!s.length) return 1;
  // GSM-7: 160 single / 153 multipart; UCS-2 (any non-latin1 char): 70 / 67
  const ucs2 = /[^\u0000-\u00ff]/.test(s);
  const [single, multi] = ucs2 ? [70, 67] : [160, 153];
  return s.length <= single ? 1 : Math.ceil(s.length / multi);
};
const callMinutes = (seconds) => Math.max(Math.ceil((Number(seconds) || 0) / 60), 0);

/** Marked-up price a rebilled sub-account pays. */
const withMarkup = (micros, markupPercent) =>
  Math.round(micros * (1 + Math.max(Number(markupPercent) || 0, 0) / 100));

// --------------------------------------------------------- entitlements ----
/** What each add-on switches on (on top of the plan). */
const ADDON_UNLOCKS = {
  conversation_ai: { modules: ["ai_agents"], features: ["conversation_ai"] },
  workflow_premium: { features: ["workflow_premium"] },
  white_label_app: { features: ["white_label_app"] },
  advanced_reporting: { features: ["advanced_reporting"] },
};
const ADDON_FEATURES = ["conversation_ai", "workflow_premium", "white_label_app", "advanced_reporting"];

/** Maps the SaaS-plan tool toggles to sub-account modules. */
const SAAS_FEATURE_MODULES = {
  conversations: ["conversations", "recordings", "phone_system"], calendars: ["calendars"], contacts: ["contacts"],
  opportunities: ["opportunities"], payments: ["payments"], ai_agents: ["ai_agents"], marketing: ["marketing"],
  automation: ["automation"], sites: ["sites"], memberships: ["memberships"], media_storage: ["media_storage"],
  reputation: ["reputation"], reporting: ["reporting"],
};

const VALID_STATUSES = [
  "trialing", "active", "past_due", "suspended", "canceling", "canceled", "expired", "unpaid", "trial_expired"
];
const BLOCKED_STATUSES = ["canceled", "unpaid", "trial_expired", "suspended", "expired"];
const RETENTION_DAYS = 60;

/** Checks if a cancelled or expired account is still within the 60-day data retention window. */
function isWithinRetentionPeriod(account, now = Date.now()) {
  if (!account) return false;
  const terminatedAt = account.canceled_at || account.suspended_at || account.trial_end;
  if (!terminatedAt) return true;
  const elapsedDays = (now - terminatedAt) / DAY;
  return elapsedDays <= RETENTION_DAYS;
}

/** Returns true if a card has expired or will expire within 30 days. */
function isCardExpiringSoon(cardOrMonth, yearOrNow, now = Date.now()) {
  let exp_month, exp_year, currentNow;
  if (typeof cardOrMonth === "object" && cardOrMonth !== null) {
    exp_month = cardOrMonth.exp_month;
    exp_year = cardOrMonth.exp_year;
    currentNow = yearOrNow || Date.now();
  } else {
    exp_month = cardOrMonth;
    exp_year = yearOrNow;
    currentNow = now || Date.now();
  }
  if (!exp_month || !exp_year) return false;
  const d = new Date(currentNow);
  const currentYear = d.getUTCFullYear();
  const currentMonth = d.getUTCMonth() + 1;
  const cardYear = exp_year < 100 ? exp_year + 2000 : exp_year;
  const monthsDiff = (cardYear - currentYear) * 12 + (exp_month - currentMonth);
  return monthsDiff <= 1;
}

/**
 * Single source of truth for "what may this agency use?".
 * Used by the UI (menus, route guards) AND by the backend (limits, sends).
 */
function accessFor(account, now = Date.now()) {
  const status = account?.status || "none";
  const plan = account?.plan_kind === "saas" ? null : getPlan(account?.plan_id);
  const addons = Object.keys(account?.addons || {});
  const modules = {};
  for (const m of MODULES) modules[m] = Boolean(plan?.modules?.includes(m));
  const features = { ...(plan?.features || {}) };
  for (const f of ADDON_FEATURES) features[f] = false;
  const limits = { ...(plan?.limits || {}) };
  for (const id of addons) {
    const u = ADDON_UNLOCKS[id];
    if (!u) continue;
    (u.modules || []).forEach((m) => { modules[m] = true; });
    (u.features || []).forEach((f) => { features[f] = true; });
  }
  const trialLeftDays = account?.trial_end ? Math.max(Math.ceil((account.trial_end - now) / DAY), 0) : 0;
  const blocked = BLOCKED_STATUSES.includes(status);
  const effectiveState = blocked
    ? "restricted"
    : status === "past_due"
    ? "grace"
    : status === "canceling" || (status === "active" && account?.cancel_at_period_end)
    ? "canceling"
    : "ok";

  return {
    status,
    state: effectiveState,
    plan_id: account?.plan_id || null,
    plan_name: plan?.name || null,
    limits, features, modules, addons,
    trial_days_left: status === "trialing" ? trialLeftDays : 0,
    in_retention: isWithinRetentionPeriod(account, now),
    retention_days_left: Math.max(0, RETENTION_DAYS - (account?.canceled_at ? Math.ceil((now - account.canceled_at) / DAY) : 0)),
  };
}

/**
 * Access of one sub-account. A sub-account sold through SaaS mode gets exactly
 * the tools its SaaS plan includes (never more than the agency itself has).
 * Everything else inherits the agency's plan.
 */
function subAccountAccess(agencyAccess, subAccount, saasPlan) {
  const out = { ...agencyAccess, modules: { ...agencyAccess.modules }, source: "agency" };
  if (subAccount?.plan_kind === "saas" && saasPlan) {
    const allowed = new Set();
    for (const [feature, mods] of Object.entries(SAAS_FEATURE_MODULES)) {
      if (saasPlan.features?.[feature]) mods.forEach((m) => allowed.add(m));
    }
    for (const m of MODULES) out.modules[m] = Boolean(agencyAccess.modules[m] && allowed.has(m));
    out.source = "saas";
    out.saas_plan_name = saasPlan.name;
    if (BLOCKED_STATUSES.includes(subAccount.status)) out.state = "restricted";
    else if (subAccount.status === "past_due" && out.state === "ok") out.state = "grace";
  }
  return out;
}

const entitlementsFor = accessFor;

module.exports = {
  MICROS_PER_CENT, MICROS_PER_USD, centsToMicros, microsToCents,
  TRIAL_DAYS, DEFAULT_TRIAL_PLAN, DUNNING_MAX_ATTEMPTS, DUNNING_RETRY_DAYS, YEARLY_DISCOUNT_MONTHS,
  PLANS, ADDONS, RATE_CARD, SAAS_FEATURES, MODULES, ADDON_UNLOCKS, SAAS_FEATURE_MODULES, BLOCKED_STATUSES, TEST_CARDS, DAY,
  VALID_STATUSES, RETENTION_DAYS, isWithinRetentionPeriod, isCardExpiringSoon,
  getPlan, getAddon, planPrice, addPeriod, periodKey,
  digitsOnly, luhnValid, cardBrand, validateCard, attachFailure, chargeOutcome,
  prorate, accountBasePrice, usageCost, smsSegments, callMinutes, withMarkup, entitlementsFor, accessFor, subAccountAccess,
};
