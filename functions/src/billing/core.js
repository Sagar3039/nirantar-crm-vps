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
const FOUNDING_DAYS = 365; // founding members: a free year, no card at signup
const FOUNDING_SEATS = 100;
const DEFAULT_TRIAL_PLAN = "team";
// GoHighLevel: a failed payment keeps FULL access for 21 days, retries continue for
// up to 30 days, then the account is locked (help article 48001208376).
const GRACE_DAYS = 21;
const DUNNING_WINDOW_DAYS = 30;
const DUNNING_RETRY_DAYS = [3, 4, 7, 7, 9]; // gap before each retry -> retries on day 3, 7, 14, 21, 30
const DUNNING_MAX_ATTEMPTS = DUNNING_RETRY_DAYS.length + 1;
const YEARLY_DISCOUNT_MONTHS = 2; // pay 10 months, get 12
// GoHighLevel "Pause Account" plan: everyone locked out, data kept, billed monthly.
const PAUSE_PRICE_CENTS = 2700;
// Sub-account deletion can be undone for 24 hours (GHL "Click here to undo").
const SUB_ACCOUNT_UNDO_HOURS = 24;
// Deletion asked for by the customer (dataRights/deletion.js): a sub-account admin deleting their own sub-account,
// or an agency owner deleting the whole agency. Longer than the 24 hours above so the agency owner(s) have time to
// see the notification and undo it.
const SELF_DELETION_GRACE_DAYS = 7;
const AGENCY_DELETION_GRACE_DAYS = 14;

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

/**
 * Agency plans. Prices are the whole amount paid at once for that billing cycle (1, 3 or 12 months); the longer the
 * cycle, the less a month costs. `legacy` plans are no longer sold: agencies already on one keep it at its price.
 */
const PLANS = [
  {
    id: "solo",
    name: "Solo",
    tagline: "For a new agency with one or two clients",
    price_monthly: 6900, // $69 a month
    price_quarterly: 17700, // $59 a month
    price_yearly: 58800, // $49 a month
    limits: { sub_accounts: 2, users: -1, contacts: 100000, media_storage_gb: -1 }, // contacts: per sub-account
    modules: STARTER_MODULES,
    features: {
      white_label: false, api_access: false, saas_mode: false, snapshots: false,
      rebilling: false, rebilling_markup: false, unlimited_sub_accounts: false, priority_support: false,
    },
  },
  {
    id: "team",
    name: "Team",
    tagline: "For an agency that is adding clients",
    price_monthly: 11900, // $119
    price_quarterly: 32700, // $109
    price_yearly: 118800, // $99
    limits: { sub_accounts: 5, users: -1, contacts: 200000, media_storage_gb: -1 },
    modules: UNLIMITED_MODULES,
    features: {
      white_label: true, api_access: true, saas_mode: false, snapshots: true,
      rebilling: true, rebilling_markup: false, unlimited_sub_accounts: false, priority_support: false,
    },
  },
  {
    id: "agency",
    name: "Agency",
    tagline: "For an agency that resells the software",
    price_monthly: 23900, // $239
    price_quarterly: 65700, // $219
    price_yearly: 238800, // $199
    limits: { sub_accounts: 20, users: -1, contacts: -1, media_storage_gb: -1 },
    modules: PRO_MODULES,
    features: {
      white_label: true, api_access: true, saas_mode: true, rebilling_markup: true, snapshots: true,
      rebilling: true, unlimited_sub_accounts: false, priority_support: true,
    },
  },
  {
    id: "enterprise",
    name: "Enterprise",
    tagline: "For a large agency, with no limits",
    price_monthly: 49900, // $499
    price_quarterly: 134700, // $449
    price_yearly: 478800, // $399
    limits: { sub_accounts: -1, users: -1, contacts: -1, media_storage_gb: -1 },
    modules: PRO_MODULES,
    features: {
      white_label: true, api_access: true, saas_mode: true, rebilling_markup: true, snapshots: true,
      rebilling: true, unlimited_sub_accounts: true, priority_support: true,
    },
  },
  {
    id: "starter",
    legacy: true,
    name: "Starter",
    tagline: "Everything you need to run one business",
    price_monthly: 9700,
    price_yearly: 97000,
    limits: { sub_accounts: 3, users: -1, contacts: -1, media_storage_gb: -1 }, // GHL: Starter = up to 3 sub-accounts; users & contacts unlimited on every plan
    modules: STARTER_MODULES,
    features: {
      white_label: false, api_access: false, saas_mode: false, snapshots: false,
      rebilling: false, rebilling_markup: false, unlimited_sub_accounts: false, priority_support: false,
    },
  },
  {
    id: "unlimited",
    legacy: true,
    name: "Unlimited",
    tagline: "Unlimited sub-accounts for growing agencies",
    price_monthly: 29700,
    price_yearly: 297000,
    limits: { sub_accounts: -1, users: -1, contacts: -1, media_storage_gb: -1 }, // -1 = unlimited. media_storage_gb: per sub-account (media/api.js)
    modules: UNLIMITED_MODULES,
    features: {
      white_label: true, api_access: true, saas_mode: false, snapshots: true,
      rebilling: true, rebilling_markup: false, unlimited_sub_accounts: true, priority_support: false, // GHL: rebilling WITHOUT markup on Unlimited
    },
  },
  {
    id: "agency_pro",
    legacy: true,
    name: "Agency Pro",
    tagline: "SaaS mode, rebilling and full white-label",
    price_monthly: 49700,
    price_yearly: 497000,
    limits: { sub_accounts: -1, users: -1, contacts: -1, media_storage_gb: -1 },
    modules: PRO_MODULES,
    features: {
      white_label: true, api_access: true, saas_mode: true, rebilling_markup: true, snapshots: true,
      rebilling: true, unlimited_sub_accounts: true, priority_support: true,
    },
  },
];

/**
 * Monthly add-ons billed with the subscription. Only add-ons that really unlock something are
 * sold: Conversation AI switches on the ai_agents module (checked by growth/aiAgents.js) and
 * Workflow Premium is required + metered by billing/hooks.chargePremiumAction for webhook /
 * custom-code / AI workflow steps. Former catalogue entries (advanced reporting, white-label
 * mobile app, extra storage, number pack) unlocked nothing and were withdrawn; accounts that
 * still carry those ids are no longer billed for them because getAddon() no longer knows them.
 */
const ADDONS = [
  { id: "workflow_premium", name: "Workflow Premium Actions", desc: "Webhooks, custom code and external AI actions inside workflows", price_monthly: 1000 },
  { id: "conversation_ai", name: "Conversation AI", desc: "AI agents that answer SMS, WhatsApp and email", price_monthly: 9900 },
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
  email: { label: "Email (platform)", unit: "email", micros: 675 },
  workflow_premium: { label: "Workflow premium action", unit: "execution", micros: 10000 },
  ai_agent: { label: "Conversation AI message", unit: "message", micros: 20000 },
  ai_image: { label: "AI image (Media Storage)", unit: "image", micros: 40000 }, // OpenAI image, 1024px, placeholder like ai_agent
};

/** Modules an agency can switch on/off for a SaaS plan. */
const SAAS_FEATURES = [
  "conversations", "calendars", "contacts", "opportunities", "payments", "ai_agents",
  "marketing", "automation", "sites", "memberships", "media_storage", "reputation", "reporting",
];

const getPlan = (id) => PLANS.find((p) => p.id === id) || null;
const getAddon = (id) => ADDONS.find((a) => a.id === id) || null;
/** Billing cycles -> months. */
const INTERVAL_MONTHS = { monthly: 1, quarterly: 3, yearly: 12 };
const INTERVALS = Object.keys(INTERVAL_MONTHS);
const intervalMonths = (interval) => INTERVAL_MONTHS[interval] || 1;
/** The whole amount of one billing cycle in cents; null when the plan is not sold for that cycle. */
const planPrice = (plan, interval) => plan[`price_${INTERVAL_MONTHS[interval] ? interval : "monthly"}`] ?? null;
/** The plans a new customer can choose. */
const PLANS_ON_SALE = PLANS.filter((p) => !p.legacy);

/**
 * Holiday offer (/holiday-offer): a new agency that starts its free trial on this plan before ends_at gets a longer
 * one. After it the plan's normal prices apply (src/pages/landing/pages/holiday-offer.html says the same).
 */
const TRIAL_OFFER = { id: "holiday-2026", plan_id: "solo", trial_days: 60, ends_at: "2027-01-01T08:00:00.000Z" }; // the end of 31 December in US Pacific time
const trialOfferAt = (now = Date.now()) => (now < Date.parse(TRIAL_OFFER.ends_at) ? TRIAL_OFFER : null);

// ---------------------------------------------------------------- time ----
const DAY = 86400000;
function addPeriod(fromMs, interval) {
  const d = new Date(fromMs);
  if (interval === "yearly") d.setUTCFullYear(d.getUTCFullYear() + 1);
  else d.setUTCMonth(d.getUTCMonth() + intervalMonths(interval));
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
  return plan ? planPrice(plan, account.interval) ?? 0 : 0;
}

// ---------------------------------------------------------------- usage ----
function usageCost(category, units) {
  const rate = RATE_CARD[category];
  if (!rate) throw new Error(`Unknown usage category: ${category}`);
  return Math.round(rate.micros * Math.max(Number(units) || 0, 0));
}

// GSM 03.38 default alphabet (1 septet each) and its extension table (escape + char = 2 septets). Anything else
// (most accented Latin letters, Devanagari, emoji, ...) switches the whole message to UCS-2.
const GSM7_BASIC = new Set(Array.from("@\u00a3$\u00a5\u00e8\u00e9\u00f9\u00ec\u00f2\u00c7\n\u00d8\u00f8\r\u00c5\u00e5\u0394_\u03a6\u0393\u039b\u03a9\u03a0\u03a8\u03a3\u0398\u039e\u00c6\u00e6\u00df\u00c9 !\"#\u00a4%&'()*+,-./0123456789:;<=>?\u00a1ABCDEFGHIJKLMNOPQRSTUVWXYZ\u00c4\u00d6\u00d1\u00dc\u00a7\u00bfabcdefghijklmnopqrstuvwxyz\u00e4\u00f6\u00f1\u00fc\u00e0"));
const GSM7_EXTENSION = new Set(Array.from("\f^{}\\[~]|\u20ac"));

/** "gsm7" or "ucs2" - the encoding a carrier uses for this text. */
function smsEncoding(text) {
  for (const c of Array.from(String(text || ""))) if (!GSM7_BASIC.has(c) && !GSM7_EXTENSION.has(c)) return "ucs2";
  return "gsm7";
}

/**
 * Billable SMS segments. GSM-7: 160 septets in one segment, 153 per part when split; an extension character
 * (^ { } \ [ ~ ] | \u20ac form feed) takes 2 septets and is never split across parts. UCS-2: 70 code units in one
 * segment, 67 per part; an emoji / astral character is a surrogate pair (2 units) and is never split either.
 */
const smsSegments = (text) => {
  const s = String(text || "");
  if (!s.length) return 1;
  const gsm = smsEncoding(s) === "gsm7";
  const units = Array.from(s).map((c) => (gsm ? (GSM7_EXTENSION.has(c) ? 2 : 1) : c.length));
  const total = units.reduce((a, b) => a + b, 0);
  const [single, part] = gsm ? [160, 153] : [70, 67];
  if (total <= single) return 1;
  let segments = 1;
  let used = 0;
  for (const u of units) {
    if (used + u > part) { segments += 1; used = 0; }
    used += u;
  }
  return segments;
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
};
const ADDON_FEATURES = ["conversation_ai", "workflow_premium"];

/** Maps the SaaS-plan tool toggles to sub-account modules. */
const SAAS_FEATURE_MODULES = {
  conversations: ["conversations", "recordings", "phone_system"], calendars: ["calendars"], contacts: ["contacts"],
  opportunities: ["opportunities"], payments: ["payments"], ai_agents: ["ai_agents"], marketing: ["marketing"],
  automation: ["automation"], sites: ["sites"], memberships: ["memberships"], media_storage: ["media_storage"],
  reputation: ["reputation"], reporting: ["reporting"],
};

/**
 * Agency / SaaS-client subscription statuses:
 *   incomplete    signed up, no card yet - must add a card to start the free trial (agency only)
 *   trialing      free trial with a card on file; auto-charges at trial end
 *   active        paid
 *   past_due      payment failed: full access for GRACE_DAYS, retries until DUNNING_WINDOW_DAYS
 *   unpaid        retries exhausted - locked, data deleted after RETENTION_DAYS
 *   canceled      cancelled - locked, data deleted after RETENTION_DAYS
 *   trial_expired trial ended with no card (accounts from before cards were required)
 *   paused        "Pause Account" plan - locked, data kept, billed PAUSE_PRICE_CENTS / month
 *   suspended     suspended by the platform (chargeback, policy) - locked, never auto-deleted
 */
const VALID_STATUSES = [
  "incomplete", "trialing", "active", "past_due", "suspended", "paused", "canceling", "canceled", "expired", "unpaid", "trial_expired"
];
const BLOCKED_STATUSES = ["canceled", "unpaid", "trial_expired", "suspended", "expired", "paused"];
/** Locked statuses whose data is permanently deleted once retention runs out. */
const PURGEABLE_STATUSES = ["canceled", "unpaid", "trial_expired", "expired"];
// GoHighLevel keeps a cancelled agency's data for 90 days, then deletes the agency and all sub-accounts.
const RETENTION_DAYS = 90;
const DELETION_REMINDER_DAYS = [60, 30, 5]; // reminders this many days before deletion

/** When the account stopped being usable (start of the retention clock). */
function terminatedAt(account) {
  // Only the stamp this code writes when access ends. Accounts that ended before it existed get
  // stamped by the first lifecycle run, so their 90 days (and reminders) start then - never from an
  // old canceled_at or trial_end, which would delete them without warning on the first run.
  return account?.terminated_at || null;
}

/** Epoch ms at which a locked account's data gets deleted, or null when it never will. */
function deletionAt(account) {
  if (!account || !PURGEABLE_STATUSES.includes(account.status)) return null;
  const t = terminatedAt(account);
  return t ? t + RETENTION_DAYS * DAY : null;
}

/** Checks if a cancelled or expired account is still within the data retention window. */
function isWithinRetentionPeriod(account, now = Date.now()) {
  if (!account) return false;
  const t = terminatedAt(account) || account.suspended_at;
  if (!t) return true;
  return (now - t) / DAY <= RETENTION_DAYS;
}

/** Why an account is locked - drives the lock screen copy and the action it offers. */
function lockReason(status) {
  switch (status) {
    case "incomplete": return "setup_required";
    case "trial_expired": return "trial_expired";
    case "unpaid": case "past_due": return "payment_failed";
    case "canceled": case "expired": return "canceled";
    case "paused": return "paused";
    case "suspended": return "suspended";
    default: return null;
  }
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
function accessFor(account, now = Date.now(), { platformSuspended = false } = {}) {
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

  let state = "ok";
  let reason = null;
  let graceDaysLeft = 0;
  if (platformSuspended) {
    state = "restricted"; reason = "platform_suspended";
  } else if (status === "incomplete") {
    state = "setup_required"; reason = "setup_required";
  } else if (status === "past_due" && account?.pause?.active) {
    state = "restricted"; reason = "paused"; // a paused account whose $27 renewal failed stays paused
  } else if (status === "past_due") {
    const since = account?.past_due_since || null;
    const graceEnd = since ? since + GRACE_DAYS * DAY : null;
    if (graceEnd && now >= graceEnd) { state = "restricted"; reason = "payment_failed"; }
    else { state = "grace"; graceDaysLeft = graceEnd ? Math.max(Math.ceil((graceEnd - now) / DAY), 0) : GRACE_DAYS; }
  } else if (BLOCKED_STATUSES.includes(status)) {
    state = "restricted"; reason = lockReason(status);
  } else if (status === "canceling" || (status === "active" && account?.cancel_at_period_end)) {
    state = "canceling";
  }

  const delAt = deletionAt(account);
  return {
    status,
    state,
    lock_reason: reason,
    plan_id: account?.plan_id || null,
    plan_name: plan?.name || null,
    limits, features, modules, addons,
    trial_days_left: status === "trialing" ? trialLeftDays : 0,
    grace_days_left: graceDaysLeft,
    deletion_at: delAt ? new Date(delAt).toISOString() : null,
    deletion_days_left: delAt ? Math.max(Math.ceil((delAt - now) / DAY), 0) : null,
    in_retention: isWithinRetentionPeriod(account, now),
    retention_days_left: delAt ? Math.max(Math.ceil((delAt - now) / DAY), 0) : RETENTION_DAYS,
  };
}

/** Default SaaS lifecycle settings (agency-level, SaaS Configurator). */
const DEFAULT_SAAS_SETTINGS = { auto_pause: true, allow_self_cancel: false };

/**
 * Access of one sub-account. A sub-account sold through SaaS mode gets exactly
 * the tools its SaaS plan includes (never more than the agency itself has).
 * Everything else inherits the agency's plan.
 */
function subAccountAccess(agencyAccess, subAccount, saasPlan, saasSettings = DEFAULT_SAAS_SETTINGS) {
  const out = { ...agencyAccess, modules: { ...agencyAccess.modules }, source: "agency" };
  if (subAccount?.plan_kind === "saas" && saasPlan) {
    const allowed = new Set();
    for (const [feature, mods] of Object.entries(SAAS_FEATURE_MODULES)) {
      if (saasPlan.features?.[feature]) mods.forEach((m) => allowed.add(m));
    }
    for (const m of MODULES) out.modules[m] = Boolean(agencyAccess.modules[m] && allowed.has(m));
    out.source = "saas";
    out.saas_plan_name = saasPlan.name;
    out.saas_status = subAccount.status;
    out.saas_self_cancel = Boolean(saasSettings?.allow_self_cancel);
    // The agency's own lock always wins; otherwise GHL "auto-pause": a SaaS client whose
    // payment failed or who cancelled is paused until they pay (only when the agency enabled it).
    if (agencyAccess.state !== "restricted") {
      const autoPause = saasSettings?.auto_pause !== false;
      const st = subAccount.status;
      if (st === "suspended") { out.state = "restricted"; out.lock_reason = "saas_payment_failed"; }
      else if (autoPause && ["past_due", "unpaid"].includes(st)) { out.state = "restricted"; out.lock_reason = "saas_payment_failed"; }
      else if (autoPause && ["canceled", "expired"].includes(st)) { out.state = "restricted"; out.lock_reason = "saas_canceled"; }
      else if (st === "past_due" && out.state === "ok") out.state = "grace";
    }
  }
  return out;
}

const entitlementsFor = accessFor;

/**
 * Platform Settings > New Agency Defaults (BillingConfig/trial_policy { trial_days }): how long the free trial of a new
 * agency lasts. Whole days, MIN_TRIAL_DAYS..MAX_TRIAL_DAYS; anything else is the built-in TRIAL_DAYS.
 */
const MIN_TRIAL_DAYS = 1;
const MAX_TRIAL_DAYS = 60;
function trialDaysOf(raw) {
  const n = Number(raw);
  return Number.isInteger(n) && n >= MIN_TRIAL_DAYS && n <= MAX_TRIAL_DAYS ? n : TRIAL_DAYS;
}
/** The founding-member places (BillingConfig/founding): never fewer than are claimed, at most 100000. */
const MAX_FOUNDING_SEATS = 100000;
function foundingSeatsProblem(seats, claimed = 0) {
  const n = Number(seats);
  if (!Number.isInteger(n) || n < 0 || n > MAX_FOUNDING_SEATS) return `Enter a whole number of places from 0 to ${MAX_FOUNDING_SEATS}.`;
  if (n < Number(claimed || 0)) return `${claimed} places are already taken, so there must be at least ${claimed}.`;
  return "";
}

module.exports = {
  MICROS_PER_CENT, MICROS_PER_USD, centsToMicros, microsToCents,
  TRIAL_DAYS, MIN_TRIAL_DAYS, MAX_TRIAL_DAYS, trialDaysOf, MAX_FOUNDING_SEATS, foundingSeatsProblem, FOUNDING_DAYS, FOUNDING_SEATS, DEFAULT_TRIAL_PLAN, DUNNING_MAX_ATTEMPTS, DUNNING_RETRY_DAYS, YEARLY_DISCOUNT_MONTHS,
  GRACE_DAYS, DUNNING_WINDOW_DAYS, PAUSE_PRICE_CENTS, SUB_ACCOUNT_UNDO_HOURS, SELF_DELETION_GRACE_DAYS, AGENCY_DELETION_GRACE_DAYS, DELETION_REMINDER_DAYS, DEFAULT_SAAS_SETTINGS,
  PLANS, ADDONS, RATE_CARD, SAAS_FEATURES, MODULES, ADDON_UNLOCKS, SAAS_FEATURE_MODULES, BLOCKED_STATUSES, PURGEABLE_STATUSES, TEST_CARDS, DAY,
  VALID_STATUSES, RETENTION_DAYS, isWithinRetentionPeriod, isCardExpiringSoon, terminatedAt, deletionAt, lockReason,
  getPlan, getAddon, planPrice, PLANS_ON_SALE, INTERVALS, intervalMonths, TRIAL_OFFER, trialOfferAt, addPeriod, periodKey,
  digitsOnly, luhnValid, cardBrand, validateCard, attachFailure, chargeOutcome,
  prorate, accountBasePrice, usageCost, smsSegments, smsEncoding, callMinutes, withMarkup, entitlementsFor, accessFor, subAccountAccess,
};
