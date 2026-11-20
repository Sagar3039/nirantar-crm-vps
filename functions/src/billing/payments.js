/**
 * Payments module (sub-account -> its own customers). Mirrors GoHighLevel's Payments app:
 * Transactions, Invoices (one-off + recurring, reminders, PDF), Estimates, Products, Payment Links,
 * Subscriptions (renewals, dunning, cancel at period end), Coupons, Tax rates, Text-to-pay.
 *
 * Two money modes per sub-account:
 *   "stripe" - the sub-account connected its own Stripe account through Stripe Connect (Standard, OAuth).
 *              Customers pay on Stripe-hosted Checkout; Stripe renews subscriptions; the Connect webhook
 *              (handleStripeEvent) marks things paid. Raw card data never reaches our servers.
 *   "test"   - no Stripe on the server (or not connected yet): the mock provider, which only accepts
 *              Stripe's published test card numbers and is labelled "Test mode" everywhere.
 *
 * Collections (client-locked, written only here):
 *   PayProduct, PayInvoice, PayLink, PayTransaction, PaySubscription, PayEstimate, PayCoupon,
 *   PaySettings/{accountId} (tax rates, reminders, numbering, Stripe connection), PayWebhookEvent/{eventId}
 */
const crypto = require("node:crypto");
const core = require("./core");
const { BillingError } = require("./service");
const appUrls = require("../lib/appUrls");
// Workflow triggers "Subscription created / cancelled": PaySubscription has no Firestore trigger, so its writes are
// reported here (queued runs; a no-op outside Cloud Functions, never throws).
const automationEvents = require("../automation/emit");
// Membership access bought through a payment link ends when its subscription is cancelled or the payment is disputed
// (growth/memberships.js; refunds reach it through its PayTransaction trigger). Lazy, and a no-op outside Cloud
// Functions so unit tests never load firebase-admin through it.
const inCloudFunctions = () => Boolean(process.env.K_SERVICE || process.env.FUNCTION_TARGET || process.env.FUNCTIONS_EMULATOR);
const membershipsHook = {
  subscriptionWritten: (id, before, after) => (inCloudFunctions() ? require("../growth/memberships").onSubscriptionWrite(id, before, after) : null),
  paymentDisputed: (txId, tx) => (inCloudFunctions() ? require("../growth/memberships").onPaymentDisputed(txId, tx) : null),
};

const bad = (m) => new BillingError("invalid-argument", m);
const pre = (m) => new BillingError("failed-precondition", m);
const COLL = {
  product: "PayProduct", invoice: "PayInvoice", link: "PayLink", transaction: "PayTransaction", subscription: "PaySubscription",
  estimate: "PayEstimate", coupon: "PayCoupon",
};
const strip = ({ id, ...r }) => r;
const DAY = core.DAY;
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const INTERVALS = ["day", "week", "month", "year"];
/** The web app's public origin (APP_ORIGIN / APP_BASE_URL, else https://<project>.web.app; see lib/appUrls.js). */
const defaultAppUrl = () => appUrls.appOrigin();
const DEFAULT_TERMS_DAYS = 7;
const SEND_LOCK_MS = 2 * 60 * 1000; // an invoice send in progress blocks a second Send / Resend
const PAY_LOCK_MS = 2 * 60 * 1000; // a test-mode payment in progress blocks a second submit

// ------------------------------------------------------------------ pure helpers (exported for tests) ----
/**
 * Calendar-correct interval math. Months/years clamp to the last day of the month (Jan 31 + 1 month = Feb 28/29)
 * and always count from the anchor so dates never drift (anchor + 2 months = Mar 31, not Mar 28).
 */
function addInterval(ms, interval, count = 1) {
  const n = Math.max(Math.round(Number(count) || 1), 0);
  if (interval === "day") return ms + n * DAY;
  if (interval === "week") return ms + n * 7 * DAY;
  if (interval !== "month" && interval !== "year") throw new Error(`Unknown interval "${interval}"`);
  const d = new Date(ms);
  const months = interval === "year" ? 12 * n : n;
  const target = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + months, 1, d.getUTCHours(), d.getUTCMinutes(), d.getUTCSeconds(), d.getUTCMilliseconds()));
  const lastDay = new Date(Date.UTC(target.getUTCFullYear(), target.getUTCMonth() + 1, 0)).getUTCDate();
  target.setUTCDate(Math.min(d.getUTCDate(), lastDay));
  return target.getTime();
}

/** nth billing date counted from the anchor (period 0 = anchor). */
const nthPeriod = (anchorMs, interval, count, n) => addInterval(anchorMs, interval, (Number(count) || 1) * n);

/** Approximate monthly value of a recurring price (for MRR). */
function monthlyValue(cents, interval, count = 1) {
  const c = Math.max(Number(count) || 1, 1);
  const perMonth = { day: 30.4375, week: 4.348125, month: 1, year: 1 / 12 }[interval] || 0;
  return Math.round((cents * perMonth) / c);
}

function couponDiscount(coupon, amount) {
  if (!coupon || !(amount > 0)) return 0;
  if (coupon.type === "percent") return Math.min(Math.round(amount * (Number(coupon.value) / 100)), amount);
  return Math.min(Math.round(Number(coupon.value) || 0), amount);
}

/** Totals: subtotal -> manual % discount -> coupon -> tax on the remainder. */
function computeTotals(items, { discountPercent = 0, coupon = null, taxPercent = 0 } = {}) {
  const subtotal = items.reduce((s, i) => s + i.qty * i.unit_cents, 0);
  const manual = Math.round(subtotal * (Number(discountPercent || 0) / 100));
  const couponCents = couponDiscount(coupon, subtotal - manual);
  const taxable = subtotal - manual - couponCents;
  const tax = Math.round(taxable * (Number(taxPercent || 0) / 100));
  return { subtotal_cents: subtotal, discount_cents: manual + couponCents, coupon_discount_cents: couponCents, tax_cents: tax, total_cents: taxable + tax };
}

/** Why a coupon can't be used right now (or null). */
function couponProblem(coupon, nowMs) {
  if (!coupon || coupon.is_active === false) return "This coupon is not active.";
  if (coupon.expires_on && coupon.expires_on < new Date(nowMs).toISOString().slice(0, 10)) return "This coupon has expired.";
  if (Number(coupon.max_uses) > 0 && Number(coupon.uses || 0) >= Number(coupon.max_uses)) return "This coupon has reached its usage limit.";
  return null;
}

/** Days from due date (negative = before) at which a reminder is due today and not yet sent. */
function reminderDue({ due_date: due, reminders_sent: sent = [] }, offsets, nowMs) {
  if (!due) return null;
  const today = Date.parse(`${new Date(nowMs).toISOString().slice(0, 10)}T00:00:00Z`);
  const diff = Math.round((today - Date.parse(`${due}T00:00:00Z`)) / DAY);
  const candidates = offsets.filter((o) => o <= diff && !sent.includes(o)).sort((a, b) => b - a);
  // Only the most recent missed offset: never fire three reminders at once after downtime.
  if (!candidates.length) return null;
  const pick = candidates[0];
  return { offset: pick, skipped: candidates.slice(1) };
}

const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const money = (cents, currency = "usd") => {
  try { return new Intl.NumberFormat("en-US", { style: "currency", currency: currency.toUpperCase() }).format((cents || 0) / 100); } catch { return `$${((cents || 0) / 100).toFixed(2)}`; }
};

/** Branded email for an invoice / estimate / reminder. Plain, table-based HTML that renders in every client. */
function documentEmail({ kind, business, doc, url, reminder = null }) {
  const label = kind === "estimate" ? "Estimate" : "Invoice";
  const cur = doc.currency || "usd";
  const rows = (doc.items || []).map((i) => `<tr><td style="padding:6px 0;color:#333">${esc(i.name)} &times; ${i.qty}</td><td style="padding:6px 0;text-align:right;color:#333">${money(i.qty * i.unit_cents, cur)}</td></tr>`).join("");
  const due = doc.due_date ? `Due ${esc(doc.due_date)}` : doc.expires_on ? `Valid until ${esc(doc.expires_on)}` : "";
  const lead = reminder != null
    ? (reminder < 0 ? `A friendly reminder: invoice ${esc(doc.number)} is due in ${-reminder} day${reminder === -1 ? "" : "s"}.`
      : reminder === 0 ? `A friendly reminder: invoice ${esc(doc.number)} is due today.`
        : `Invoice ${esc(doc.number)} is ${reminder} day${reminder === 1 ? "" : "s"} overdue.`)
    : `${esc(business.name)} sent you ${kind === "estimate" ? "an estimate" : "an invoice"} for ${money(doc.total_cents, cur)}.`;
  const cta = kind === "estimate" ? "Review Estimate" : "Pay Invoice";
  const html = `<!doctype html><html><body style="margin:0;background:#f4f5f7;font-family:Arial,Helvetica,sans-serif">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background:#f4f5f7;padding:24px 0"><tr><td align="center">
<table role="presentation" width="560" cellpadding="0" cellspacing="0" style="background:#ffffff;border-radius:12px;padding:28px;max-width:560px">
<tr><td style="font-size:16px;font-weight:bold;color:#111">${esc(business.name)}</td></tr>
<tr><td style="padding-top:16px;font-size:14px;color:#333">Hi ${esc(doc.customer_name || "there")},</td></tr>
<tr><td style="padding-top:8px;font-size:14px;color:#333">${lead}</td></tr>
<tr><td style="padding-top:18px;font-size:13px;color:#666">${label} <strong style="color:#111">${esc(doc.number || "")}</strong>${due ? ` &middot; ${due}` : ""}</td></tr>
<tr><td style="padding-top:8px"><table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="font-size:13px;border-top:1px solid #eee">${rows}
${doc.discount_cents ? `<tr><td style="padding:6px 0;color:#0a7a3d">Discount</td><td style="padding:6px 0;text-align:right;color:#0a7a3d">-${money(doc.discount_cents, cur)}</td></tr>` : ""}
${doc.tax_cents ? `<tr><td style="padding:6px 0;color:#333">${esc(doc.tax_name || "Tax")}</td><td style="padding:6px 0;text-align:right;color:#333">${money(doc.tax_cents, cur)}</td></tr>` : ""}
<tr><td style="padding:10px 0;border-top:1px solid #eee;font-weight:bold;color:#111">Total</td><td style="padding:10px 0;border-top:1px solid #eee;text-align:right;font-weight:bold;color:#111">${money(doc.total_cents, cur)}</td></tr></table></td></tr>
<tr><td style="padding-top:20px"><a href="${esc(url)}" style="display:inline-block;background:#2563eb;color:#ffffff;text-decoration:none;font-size:14px;font-weight:bold;padding:11px 20px;border-radius:8px">${cta}</a></td></tr>
${doc.notes ? `<tr><td style="padding-top:18px;font-size:12px;color:#666;white-space:pre-wrap">${esc(doc.notes)}</td></tr>` : ""}
<tr><td style="padding-top:22px;font-size:11px;color:#999">Questions? Reply to this email${business.phone ? ` or call ${esc(business.phone)}` : ""}.</td></tr>
</table></td></tr></table></body></html>`;
  const subject = reminder != null
    ? (reminder > 0 ? `Overdue: invoice ${doc.number} from ${business.name}` : `Reminder: invoice ${doc.number} from ${business.name}`)
    : `${label} ${doc.number} from ${business.name}`;
  const text = `${lead.replace(/<[^>]+>/g, "")}\n\n${label} ${doc.number || ""}: ${money(doc.total_cents, cur)}${due ? ` (${due})` : ""}\n${cta}: ${url}\n`;
  const sms = reminder != null
    ? `${business.name}: ${reminder > 0 ? `invoice ${doc.number} is overdue` : `reminder, invoice ${doc.number} is due${reminder === 0 ? " today" : ` in ${-reminder}d`}`} (${money(doc.total_cents, cur)}). Pay here: ${url}`
    : `${business.name}: ${kind === "estimate" ? "estimate" : "invoice"} ${doc.number} for ${money(doc.total_cents, cur)}. ${kind === "estimate" ? "Review" : "Pay"} here: ${url}`;
  return { subject, html, text, sms };
}

// ------------------------------------------------------------------------------------------ service ----
/**
 * @param {object} deps
 *   db, provider (mock contract), billing (billing service: getAccount/subKey/ensureAccount/connectStripe),
 *   clock, stripe (gateway from stripe.js or null), notify ({ email, sms } async senders or null),
 *   appUrl () => base URL of the web app used in links we send.
 */
function createPaymentsService({ db, provider, billing, clock = () => Date.now(), stripe = null, notify = null, appUrl = defaultAppUrl, automation = automationEvents, memberships = membershipsHook }) {
  const col = (t) => db.collection(COLL[t] || t);
  /** Report a PaySubscription write to the workflow engine (created / cancelled triggers) and to memberships. */
  const subscriptionWritten = async (id, before, after) => {
    await Promise.resolve().then(() => memberships?.subscriptionWritten?.(id, before, after)).catch((err) => console.warn("[payments] membership access not updated:", err?.message));
    return Promise.resolve(automation?.emitDocChange?.("PaySubscription", id, before, after)).catch(() => null);
  };
  const iso = (ms) => new Date(ms).toISOString();
  const today = () => iso(clock()).slice(0, 10);
  const token = () => crypto.randomBytes(12).toString("hex");
  const str = (v, n = 200) => String(v ?? "").trim().slice(0, n);
  const cents = (v, label) => {
    const n = Math.round(Number(v));
    if (!(n >= 0 && n <= 100000000)) throw bad(`${label} is invalid.`);
    return n;
  };
  const dateOrNull = (v, label) => {
    const s = str(v, 10);
    if (!s) return null;
    if (!/^\d{4}-\d{2}-\d{2}$/.test(s) || Number.isNaN(Date.parse(`${s}T00:00:00Z`))) throw bad(`${label} must be a date (YYYY-MM-DD).`);
    return s;
  };
  /** The account's payment terms (Settings -> Invoices), or 7 days when they are missing / invalid. */
  const termsDays = (settings) => {
    const d = Math.round(Number(settings?.payment_terms_days));
    return Number.isFinite(d) && d >= 0 && d <= 365 ? d : DEFAULT_TERMS_DAYS;
  };
  const addDays = (ymd, days) => iso(Date.parse(`${ymd}T00:00:00Z`) + days * DAY).slice(0, 10);
  const base = () => String(appUrl() || defaultAppUrl()).replace(/\/+$/, "");
  const publicUrl = (type, tok, origin = null) => `${(origin || base()).replace(/\/+$/, "")}/pay/${type}/${tok}`;

  // ------------------------------------------------------------- settings ----
  const DEFAULT_SETTINGS = {
    tax_rates: [], default_tax_rate_id: null,
    invoice_prefix: "INV", estimate_prefix: "EST", next_invoice_number: 1001, next_estimate_number: 1001,
    payment_terms_days: 14, invoice_footer: "",
    reminders: { enabled: true, offsets: [-3, 1, 7, 14], channels: { email: true, sms: false } },
    subscriptions: { retry_days: [1, 3, 5, 7], final_action: "cancel" },
    business: { name: "", email: "", phone: "", address: "" },
    currency: "usd",
  };

  async function getSettings(accountId) {
    const snap = await db.collection("PaySettings").doc(accountId).get();
    const d = snap.exists ? snap.data() : {};
    return {
      ...DEFAULT_SETTINGS, ...d,
      reminders: { ...DEFAULT_SETTINGS.reminders, ...(d.reminders || {}), channels: { ...DEFAULT_SETTINGS.reminders.channels, ...(d.reminders?.channels || {}) } },
      subscriptions: { ...DEFAULT_SETTINGS.subscriptions, ...(d.subscriptions || {}) },
      business: { ...DEFAULT_SETTINGS.business, ...(d.business || {}) },
      tax_rates: Array.isArray(d.tax_rates) ? d.tax_rates : [],
    };
  }

  async function writeSettings(accountId, patch) {
    const ref = db.collection("PaySettings").doc(accountId);
    const snap = await ref.get();
    const cur = snap.exists ? snap.data() : { account_id: accountId, created_at: iso(clock()) };
    const next = { ...cur, ...patch, account_id: accountId, updated_at: iso(clock()) };
    await ref.set(next);
    return next;
  }

  /** Public settings view (never returns OAuth internals). */
  function settingsView(s) {
    const { stripe: st, ...rest } = s;
    return { ...rest, stripe: st ? { connected: Boolean(st.connected), account_id: st.account_id || null, livemode: Boolean(st.livemode), charges_enabled: Boolean(st.charges_enabled), payouts_enabled: Boolean(st.payouts_enabled), business_name: st.business_name || "", connected_at: st.connected_at || null } : null };
  }

  async function saveSettings(accountId, input = {}) {
    const cur = await getSettings(accountId);
    const patch = {};
    if (input.tax_rates !== undefined) {
      if (!Array.isArray(input.tax_rates) || input.tax_rates.length > 20) throw bad("Add up to 20 tax rates.");
      patch.tax_rates = input.tax_rates.map((r) => {
        const name = str(r.name, 60);
        const percent = Number(r.percent);
        if (!name) throw bad("Every tax rate needs a name.");
        if (!(percent >= 0 && percent <= 100)) throw bad(`Tax rate "${name}" must be between 0 and 100%.`);
        return { id: /^[a-z0-9_-]{4,40}$/i.test(String(r.id || "")) ? String(r.id) : `tax_${crypto.randomBytes(4).toString("hex")}`, name, percent: Math.round(percent * 1000) / 1000 };
      });
      const def = input.default_tax_rate_id ?? cur.default_tax_rate_id;
      patch.default_tax_rate_id = patch.tax_rates.some((r) => r.id === def) ? def : null;
    } else if (input.default_tax_rate_id !== undefined) {
      patch.default_tax_rate_id = cur.tax_rates.some((r) => r.id === input.default_tax_rate_id) ? input.default_tax_rate_id : null;
    }
    if (input.reminders !== undefined) {
      const r = input.reminders || {};
      const offsets = (Array.isArray(r.offsets) ? r.offsets : String(r.offsets || "").split(","))
        .map((x) => Math.round(Number(String(x).trim()))).filter((x) => Number.isFinite(x) && x >= -60 && x <= 180);
      patch.reminders = {
        enabled: r.enabled !== false, offsets: [...new Set(offsets)].sort((a, b) => a - b).slice(0, 8),
        channels: { email: r.channels?.email !== false, sms: Boolean(r.channels?.sms) },
      };
    }
    if (input.subscriptions !== undefined) {
      const sct = input.subscriptions || {};
      const retry = (Array.isArray(sct.retry_days) ? sct.retry_days : String(sct.retry_days || "").split(","))
        .map((x) => Math.round(Number(String(x).trim()))).filter((x) => x >= 1 && x <= 30).slice(0, 6);
      patch.subscriptions = { retry_days: retry.length ? retry : DEFAULT_SETTINGS.subscriptions.retry_days, final_action: sct.final_action === "unpaid" ? "unpaid" : "cancel" };
    }
    if (input.business !== undefined) {
      const b = input.business || {};
      const email = str(b.email, 200).toLowerCase();
      if (email && !EMAIL_RE.test(email)) throw bad("Business email is invalid.");
      patch.business = { name: str(b.name, 120), email, phone: str(b.phone, 40), address: str(b.address, 300) };
    }
    if (input.invoice_prefix !== undefined) patch.invoice_prefix = str(input.invoice_prefix, 8).toUpperCase().replace(/[^A-Z0-9-]/g, "") || "INV";
    if (input.estimate_prefix !== undefined) patch.estimate_prefix = str(input.estimate_prefix, 8).toUpperCase().replace(/[^A-Z0-9-]/g, "") || "EST";
    if (input.payment_terms_days !== undefined) {
      const d = Math.round(Number(input.payment_terms_days));
      if (!(d >= 0 && d <= 365)) throw bad("Payment terms must be 0 to 365 days.");
      patch.payment_terms_days = d;
    }
    if (input.invoice_footer !== undefined) patch.invoice_footer = str(input.invoice_footer, 500);
    const next = await writeSettings(accountId, patch);
    return { ok: true, settings: settingsView(await getSettings(accountId).then((s) => ({ ...s, ...next }))) };
  }

  /** Transactional per-account counter -> "INV-1001". */
  async function nextNumber(accountId, kind) {
    const ref = db.collection("PaySettings").doc(accountId);
    const field = kind === "estimate" ? "next_estimate_number" : "next_invoice_number";
    return db.runTransaction(async (tx) => {
      const snap = await tx.get(ref);
      const d = snap.exists ? snap.data() : { account_id: accountId, created_at: iso(clock()) };
      const n = Number(d[field]) || 1001;
      tx.set(ref, { ...d, [field]: n + 1 });
      const prefix = (kind === "estimate" ? d.estimate_prefix : d.invoice_prefix) || (kind === "estimate" ? "EST" : "INV");
      return `${prefix}-${n}`;
    });
  }

  async function businessFor(accountId, settings = null) {
    const s = settings || await getSettings(accountId);
    const sa = await db.collection("SubAccount").doc(accountId).get();
    const d = sa.exists ? sa.data() : {};
    return {
      name: s.business.name || d.name || "Business", email: s.business.email || d.email || "", phone: s.business.phone || d.phone || "",
      address: s.business.address || [d.address, d.city, d.state, d.postal_code || d.zip, d.country].filter(Boolean).join(", "),
    };
  }

  // ----------------------------------------------------------- connection ----
  const stripeReady = () => Boolean(stripe && stripe.configured);

  /** { mode: "stripe"|"test", connected, account_id, ... } for one sub-account. */
  async function connection(accountId, settings = null) {
    const s = settings || await getSettings(accountId);
    if (s.stripe?.connected && s.stripe.account_id) {
      return { mode: "stripe", connected: true, account_id: s.stripe.account_id, livemode: Boolean(s.stripe.livemode), charges_enabled: s.stripe.charges_enabled !== false, payouts_enabled: Boolean(s.stripe.payouts_enabled), business_name: s.stripe.business_name || "", connected_at: s.stripe.connected_at || null, server_ready: stripeReady() };
    }
    const owner = billing?.getAccount ? await billing.getAccount(billing.subKey(accountId)) : null;
    if (owner?.stripe_connect?.connected) return { mode: "test", ...owner.stripe_connect, connected: true, server_ready: stripeReady() };
    return { mode: stripeReady() ? "stripe" : "test", connected: false, server_ready: stripeReady(), connect_ready: Boolean(stripe?.connectReady) };
  }

  // -------------------------------------------------------------- CRUD ----
  async function list(type, accountId) {
    if (!COLL[type]) throw bad("Unknown resource.");
    const snap = await col(type).where("account_id", "==", accountId).limit(1000).get();
    return snap.docs.map((d) => ({ id: d.id, ...d.data() })).sort((a, b) => (a.created_at < b.created_at ? 1 : -1));
  }

  async function getOwned(type, accountId, id) {
    if (!id) throw bad("Not found.");
    const snap = await col(type).doc(String(id)).get();
    if (!snap.exists || snap.data().account_id !== accountId) throw bad("Not found.");
    return { id: String(id), ...snap.data() };
  }

  function cleanItems(raw) {
    if (!Array.isArray(raw) || raw.length === 0) throw bad("Add at least one item.");
    return raw.slice(0, 50).map((i) => {
      const name = str(i.name, 120);
      if (!name) throw bad("Every item needs a name.");
      const qty = Math.round(Number(i.qty || 1));
      if (!(qty >= 1 && qty <= 10000)) throw bad("Quantity is invalid.");
      return { name, qty, unit_cents: cents(i.unit_cents, "Item price"), product_id: i.product_id ? String(i.product_id).slice(0, 64) : null };
    });
  }

  function resolveTax(settings, input) {
    if (input.tax_rate_id) {
      const r = settings.tax_rates.find((x) => x.id === input.tax_rate_id);
      if (!r) throw bad("That tax rate no longer exists. Pick another one in the form.");
      return { tax_rate_id: r.id, tax_name: r.name, tax_percent: r.percent };
    }
    const t = Number(input.tax_percent || 0);
    if (!(t >= 0 && t <= 100)) throw bad("Discount and tax must be between 0 and 100%.");
    return { tax_rate_id: null, tax_name: t ? "Tax" : "", tax_percent: t };
  }

  async function findCoupon(accountId, code) {
    const c = str(code, 40).toUpperCase();
    if (!c) return null;
    const snap = await col("coupon").where("account_id", "==", accountId).where("code", "==", c).limit(1).get();
    if (snap.empty) throw bad(`Coupon "${c}" does not exist.`);
    const d = snap.docs[0];
    return { id: d.id, ...d.data() };
  }

  async function usableCoupon(accountId, code) {
    const coupon = await findCoupon(accountId, code);
    if (!coupon) return null;
    const why = couponProblem(coupon, clock());
    if (why) throw pre(why);
    return coupon;
  }

  function cleanContact(input) {
    const email = str(input.customer_email, 200).toLowerCase();
    if (email && !EMAIL_RE.test(email)) throw bad("Customer email is invalid.");
    const phone = str(input.customer_phone, 30);
    if (phone && !/^\+?[\d\s().-]{6,30}$/.test(phone)) throw bad("Customer phone is invalid.");
    return { customer_name: str(input.customer_name), customer_email: email, customer_phone: phone, contact_id: input.contact_id ? String(input.contact_id).slice(0, 64) : null };
  }

  function cleanRecurring(r) {
    if (!r || r.enabled === false) return null;
    const interval = String(r.interval || "month");
    if (!INTERVALS.includes(interval) || interval === "day") throw bad("Repeat must be weekly, monthly or yearly.");
    const count = Math.round(Number(r.interval_count || 1));
    if (!(count >= 1 && count <= 12)) throw bad("Repeat every 1 to 12 periods.");
    const start = dateOrNull(r.start_date, "Start date");
    if (!start) throw bad("Pick the date the first invoice goes out.");
    const end = dateOrNull(r.end_date, "End date");
    if (end && end < start) throw bad("End date must be after the start date.");
    const dueIn = Math.round(Number(r.due_in_days ?? 14));
    if (!(dueIn >= 0 && dueIn <= 365)) throw bad("Due in must be 0 to 365 days.");
    return { interval, interval_count: count, start_date: start, end_date: end, due_in_days: dueIn, channels: { email: r.channels?.email !== false, sms: Boolean(r.channels?.sms) } };
  }

  async function save(type, accountId, input = {}, id = null) {
    const now = iso(clock());
    let doc;
    const settings = ["invoice", "link", "estimate"].includes(type) ? await getSettings(accountId) : null;
    if (type === "product") {
      const name = str(input.name, 120);
      if (!name) throw bad("Product name is required.");
      const interval = input.interval && input.interval !== "one_time" ? input.interval : "one_time";
      if (!["one_time", ...INTERVALS].includes(interval)) throw bad("Invalid billing interval.");
      const count = interval === "one_time" ? 1 : Math.round(Number(input.interval_count || 1));
      if (!(count >= 1 && count <= 52)) throw bad("Bill every 1 to 52 periods.");
      const trial = interval === "one_time" ? 0 : Math.round(Number(input.trial_days || 0));
      if (!(trial >= 0 && trial <= 365)) throw bad("Trial must be 0 to 365 days.");
      doc = { name, description: str(input.description, 500), price_cents: cents(input.price_cents, "Price"), interval, interval_count: count, trial_days: trial, currency: "usd", is_active: input.is_active !== false };
    } else if (type === "invoice" || type === "estimate") {
      const items = cleanItems(input.items);
      const discount = Number(input.discount_percent || 0);
      if (!(discount >= 0 && discount <= 100)) throw bad("Discount and tax must be between 0 and 100%.");
      const contact = cleanContact(input);
      if (!contact.customer_name) throw bad("Customer name is required.");
      const tax = resolveTax(settings, input);
      const coupon = input.coupon_code ? await usableCoupon(accountId, input.coupon_code) : null;
      doc = {
        ...contact, title: str(input.title, 120) || (type === "estimate" ? "Estimate" : "Invoice"), items, discount_percent: discount, ...tax,
        coupon_code: coupon ? coupon.code : null, coupon_id: coupon ? coupon.id : null,
        ...computeTotals(items, { discountPercent: discount, coupon, taxPercent: tax.tax_percent }),
        notes: str(input.notes, 1000), currency: "usd",
      };
      if (type === "invoice") {
        const rec = cleanRecurring(input.recurring);
        if (!rec) {
          // Issue date: as given, else the existing invoice's, else today. Due date: as given, else issue date + terms.
          let issue = dateOrNull(input.issue_date, "Issue date");
          if (!issue && id) {
            const cur = await getOwned("invoice", accountId, id);
            issue = cur.issue_date || (cur.created_at ? String(cur.created_at).slice(0, 10) : null);
          }
          doc.issue_date = issue || today();
          doc.due_date = dateOrNull(input.due_date, "Due date") || addDays(doc.issue_date, termsDays(settings));
        } else {
          doc.due_date = dateOrNull(input.due_date, "Due date");
        }
        if (rec && id) {
          const cur = await getOwned("invoice", accountId, id);
          if (!cur.recurring) throw pre("Create a new invoice to set up a recurring schedule.");
        }
        if (rec) {
          doc.recurring = rec;
          doc.recurring_active = true;
          doc.recurring_next_at = `${rec.start_date}T00:00:00.000Z`;
          doc.recurring_cycles = 0;
        }
      } else {
        doc.expires_on = dateOrNull(input.expires_on, "Expiry date");
      }
    } else if (type === "link") {
      const items = cleanItems(input.items);
      const tax = resolveTax(settings, input);
      doc = {
        name: str(input.name, 120) || "Payment link", description: str(input.description, 500), items, ...tax,
        ...computeTotals(items, { taxPercent: tax.tax_percent }), allow_coupons: input.allow_coupons !== false,
        collect_phone: Boolean(input.collect_phone), is_active: input.is_active !== false, currency: "usd",
      };
    } else if (type === "coupon") {
      const code = str(input.code, 30).toUpperCase();
      if (!/^[A-Z0-9_-]{3,30}$/.test(code)) throw bad("Coupon code must be 3 to 30 letters, numbers, - or _.");
      const ctype = input.type === "amount" ? "amount" : "percent";
      const value = ctype === "percent" ? Number(input.value) : cents(input.value, "Discount amount");
      if (ctype === "percent" && !(value > 0 && value <= 100)) throw bad("Percent off must be between 1 and 100.");
      if (ctype === "amount" && !(value > 0)) throw bad("Amount off must be more than zero.");
      const maxUses = Math.round(Number(input.max_uses || 0));
      if (!(maxUses >= 0 && maxUses <= 1000000)) throw bad("Max uses is invalid.");
      const dup = await col("coupon").where("account_id", "==", accountId).where("code", "==", code).limit(2).get();
      if (dup.docs.some((d) => d.id !== id)) throw bad(`A coupon with code ${code} already exists.`);
      doc = { code, name: str(input.name, 80) || code, type: ctype, value, expires_on: dateOrNull(input.expires_on, "Expiry date"), max_uses: maxUses, is_active: input.is_active !== false };
    } else throw bad("This resource cannot be edited.");

    if (id) {
      const cur = await getOwned(type, accountId, id);
      if (type === "invoice" && ["paid", "void", "refunded", "partially_refunded"].includes(cur.status)) throw pre("A paid or void invoice cannot be edited.");
      if (type === "estimate" && ["accepted", "invoiced", "void"].includes(cur.status)) throw pre("An accepted, invoiced or void estimate cannot be edited.");
      if (type === "invoice" && cur.recurring && doc.recurring) {
        // keep the schedule's progress when only the content changes
        doc.recurring_cycles = cur.recurring_cycles || 0;
        doc.recurring_next_at = cur.recurring_cycles ? cur.recurring_next_at : doc.recurring_next_at;
      }
      await col(type).doc(id).set({ ...strip(cur), ...doc, updated_at: now });
      return { id, ...cur, ...doc };
    }
    const row = { ...doc, account_id: accountId, created_at: now };
    if (type === "invoice") {
      Object.assign(row, { status: doc.recurring ? "recurring" : "draft", number: doc.recurring ? "RECURRING" : await nextNumber(accountId, "invoice"), public_token: token(), reminders_sent: [] });
    }
    if (type === "estimate") Object.assign(row, { status: "draft", number: await nextNumber(accountId, "estimate"), public_token: token() });
    if (type === "link") row.public_token = token();
    if (type === "coupon") row.uses = 0;
    const ref = await col(type).add(row);
    return { id: ref.id, ...row };
  }

  async function remove(type, accountId, id) {
    if (!["product", "invoice", "link", "estimate", "coupon"].includes(type)) throw bad("This resource cannot be deleted.");
    const cur = await getOwned(type, accountId, id);
    if (type === "invoice" && ["paid", "partially_refunded", "refunded"].includes(cur.status)) throw pre("Paid invoices cannot be deleted. Refund the payment instead.");
    await col(type).doc(id).delete();
    return { ok: true };
  }

  // ------------------------------------------------------------ delivery ----
  async function deliver(accountId, { kind, doc, channels = { email: true, sms: false }, reminder = null }) {
    const settings = await getSettings(accountId);
    const business = await businessFor(accountId, settings);
    const url = publicUrl(kind, doc.public_token);
    const msg = documentEmail({ kind, business, doc, url, reminder });
    const out = { url };
    let phone = doc.customer_phone;
    let email = doc.customer_email;
    let contact = null;
    if (doc.contact_id) {
      const c = await db.collection("Contact").doc(doc.contact_id).get();
      if (c.exists && c.data().sub_account_id === accountId) {
        contact = c.data();
        phone = phone || contact.phone || "";
        email = email || String(contact.email || "").toLowerCase();
      }
    }
    // The contact's Do Not Disturb settings apply to invoices, estimates and reminders too.
    const dnd = (ch) => Boolean(contact?.dnd_settings?.all || contact?.dnd_settings?.[ch]);
    if (channels.email) {
      if (!email) out.email = { ok: false, error: "No email address on this customer." };
      else if (dnd("email")) out.email = { ok: false, error: "This contact has Do Not Disturb on for email." };
      else if (!notify?.email) out.email = { ok: false, error: "Email sending is not available." };
      else {
        try { await notify.email({ accountId, to: email, subject: msg.subject, html: msg.html, text: msg.text, replyTo: business.email || undefined }); out.email = { ok: true, to: email }; }
        catch (err) { out.email = { ok: false, error: err.message || "Email failed." }; }
      }
    }
    if (channels.sms) {
      if (!phone) out.sms = { ok: false, error: "No phone number on this customer." };
      else if (dnd("sms")) out.sms = { ok: false, error: "This contact has Do Not Disturb on for SMS." };
      else if (!notify?.sms) out.sms = { ok: false, error: "SMS sending is not available." };
      else {
        try { await notify.sms({ accountId, to: phone, message: msg.sms, contactId: doc.contact_id || null }); out.sms = { ok: true, to: phone }; }
        catch (err) { out.sms = { ok: false, error: err.message || "SMS failed." }; }
      }
    }
    return out;
  }

  // ------------------------------------------------------------ invoices ----
  async function recordTx(row) {
    const ref = row.id ? col("transaction").doc(row.id) : null;
    const { id, ...data } = row;
    if (ref) { await ref.set(data); return { id, ...data }; }
    const r = await col("transaction").add(data);
    return { id: r.id, ...data };
  }

  async function invoiceAction(accountId, id, action, payload = {}) {
    const inv = await getOwned("invoice", accountId, id);
    const now = iso(clock());
    if (action === "send" || action === "resend") {
      const channels = payload.channels || { email: true, sms: false };
      const ref = col("invoice").doc(id);
      // Claim the send atomically: a double click, or Send and Resend racing, must not deliver twice or
      // overwrite a newer state (e.g. a payment that lands while the email goes out).
      const claim = await db.runTransaction(async (tx) => {
        const snap = await tx.get(ref);
        const cur = snap.exists ? { id, ...snap.data() } : null;
        if (!cur || cur.account_id !== accountId) throw bad("Invoice not found.");
        if (cur.status === "recurring") throw pre("This is a recurring schedule. Invoices are created and sent from it automatically.");
        if (["paid", "void", "refunded", "partially_refunded"].includes(cur.status)) throw pre(`Invoice is already ${cur.status.replace("_", " ")}.`);
        if (cur.send_lock_until && Date.parse(cur.send_lock_until) > clock()) throw pre("This invoice is being sent right now. Wait a moment, then refresh.");
        // "Send" on an invoice that is already sent (stale screen, second click) is a no-op; "Resend" sends again.
        if (action === "send" && cur.status === "sent") return { already: true, cur };
        const patch = { status: "sent", sent_at: cur.sent_at || now, last_sent_at: now, send_lock_until: iso(clock() + SEND_LOCK_MS) };
        tx.update(ref, patch);
        return { cur: { ...cur, ...patch } };
      });
      const url = publicUrl("invoice", claim.cur.public_token);
      if (claim.already) return { ok: true, already_sent: true, url, delivery: { url } };
      let delivery = null;
      try {
        delivery = (channels.email || channels.sms) ? await deliver(accountId, { kind: "invoice", doc: claim.cur, channels }) : { url };
      } finally {
        // Only the delivery result and the lock are written: status / payment fields may have changed meanwhile.
        await ref.update({ send_lock_until: null, ...(delivery ? { last_delivery: { email: delivery.email || null, sms: delivery.sms || null, at: now } } : {}) });
      }
      return { ok: true, url: delivery.url, delivery };
    }
    if (action === "void") {
      if (["paid", "partially_refunded"].includes(inv.status)) throw pre("Refund a paid invoice instead of voiding it.");
      await col("invoice").doc(id).set({ ...strip(inv), status: "void", voided_at: now, recurring_active: false });
      return { ok: true };
    }
    if (action === "stop_recurring" || action === "resume_recurring") {
      if (!inv.recurring) throw pre("This invoice does not repeat.");
      await col("invoice").doc(id).set({ ...strip(inv), recurring_active: action === "resume_recurring" });
      return { ok: true };
    }
    if (action === "record_payment") {
      if (["paid", "void", "recurring"].includes(inv.status)) throw pre(inv.status === "paid" ? "Invoice is already paid." : "This invoice cannot take a payment.");
      const method = ["cash", "cheque", "bank_transfer", "other"].includes(payload.method) ? payload.method : "other";
      await col("invoice").doc(id).set({ ...strip(inv), status: "paid", paid_at: now, paid_via: method });
      await recordTx({
        account_id: accountId, source: "invoice", source_id: id, description: `${inv.number} - ${inv.customer_name}`, customer_name: inv.customer_name, customer_email: inv.customer_email || "",
        contact_id: inv.contact_id || null, amount_cents: inv.total_cents, status: "succeeded", method, mode: "manual", created_at: now,
      });
      if (inv.coupon_id) await redeemCoupon(inv.coupon_id);
      return { ok: true };
    }
    throw bad("Unknown action.");
  }

  /** Recurring templates -> real invoices (called by the daily scheduler). */
  async function generateRecurring(nowMs = clock()) {
    const snap = await col("invoice").where("recurring_active", "==", true).limit(2000).get();
    const results = [];
    for (const d of snap.docs) {
      const tpl = { id: d.id, ...d.data() };
      if (!tpl.recurring || tpl.status !== "recurring" || !tpl.recurring_next_at || Date.parse(tpl.recurring_next_at) > nowMs) continue;
      const r = tpl.recurring;
      const runAt = Date.parse(tpl.recurring_next_at);
      const issue = iso(runAt).slice(0, 10);
      const due = iso(runAt + r.due_in_days * DAY).slice(0, 10);
      const number = await nextNumber(tpl.account_id, "invoice");
      const child = {
        ...strip(tpl), status: "draft", number, public_token: token(), parent_id: tpl.id, due_date: due, issue_date: issue,
        created_at: iso(nowMs), reminders_sent: [], recurring: null, recurring_active: false, recurring_next_at: null, recurring_cycles: null,
        // a coupon with duration "once" only applies to the first generated invoice
        ...(tpl.recurring_cycles > 0 && tpl.coupon_id ? { coupon_id: null, coupon_code: null, ...computeTotals(tpl.items, { discountPercent: tpl.discount_percent, taxPercent: tpl.tax_percent }) } : {}),
      };
      const ref = await col("invoice").add(child);
      const cycles = (tpl.recurring_cycles || 0) + 1;
      const anchor = Date.parse(`${r.start_date}T00:00:00Z`);
      const nextAt = nthPeriod(anchor, r.interval, r.interval_count, cycles);
      const ended = r.end_date && iso(nextAt).slice(0, 10) > r.end_date;
      await col("invoice").doc(tpl.id).set({ ...strip(tpl), recurring_cycles: cycles, recurring_next_at: iso(nextAt), recurring_active: !ended, last_generated_id: ref.id, last_generated_at: iso(nowMs) });
      let delivery = null;
      try { delivery = await invoiceAction(tpl.account_id, ref.id, "send", { channels: r.channels }); } catch (err) { delivery = { error: err.message }; }
      results.push({ template: tpl.id, invoice: ref.id, number, delivery });
    }
    return results;
  }

  /** Overdue / upcoming reminders (daily). */
  async function sendReminders(nowMs = clock()) {
    const snap = await col("invoice").where("status", "==", "sent").limit(3000).get();
    const cache = new Map();
    const out = [];
    for (const d of snap.docs) {
      const inv = { id: d.id, ...d.data() };
      if (!inv.due_date || inv.reminders_paused) continue;
      if (!cache.has(inv.account_id)) cache.set(inv.account_id, await getSettings(inv.account_id));
      const s = cache.get(inv.account_id);
      if (!s.reminders.enabled || !s.reminders.offsets.length) continue;
      const due = reminderDue(inv, s.reminders.offsets, nowMs);
      if (!due) continue;
      // Claim the reminder first, on the invoice as it is NOW: it may have been paid or voided since the query,
      // and two overlapping runs must not both send. Only reminder fields are written, never a stale copy.
      const ref = col("invoice").doc(inv.id);
      const claimed = await db.runTransaction(async (tx) => {
        const cur = await tx.get(ref);
        if (!cur.exists || cur.data().status !== "sent" || (cur.data().reminders_sent || []).includes(due.offset)) return false;
        tx.set(ref, { reminders_sent: [...new Set([...(cur.data().reminders_sent || []), due.offset, ...due.skipped])], last_reminder_at: iso(nowMs) }, { merge: true });
        return true;
      });
      if (!claimed) continue;
      const delivery = await deliver(inv.account_id, { kind: "invoice", doc: inv, channels: s.reminders.channels, reminder: due.offset });
      await ref.set({ last_delivery: { email: delivery.email || null, sms: delivery.sms || null, at: iso(nowMs), reminder: due.offset } }, { merge: true });
      out.push({ invoice: inv.id, offset: due.offset, email: delivery.email?.ok || false, sms: delivery.sms?.ok || false });
    }
    return out;
  }

  // ----------------------------------------------------------- estimates ----
  async function estimateAction(accountId, id, action, payload = {}) {
    const est = await getOwned("estimate", accountId, id);
    const now = iso(clock());
    if (action === "send") {
      // Same claim as invoices: a double click (or two tabs) delivers once, and only the send fields are written,
      // so an acceptance that lands meanwhile is never overwritten by a stale copy.
      const ref = col("estimate").doc(id);
      const claim = await db.runTransaction(async (tx) => {
        const snap = await tx.get(ref);
        const cur = snap.exists ? { id, ...snap.data() } : null;
        if (!cur || cur.account_id !== accountId) throw bad("Estimate not found.");
        if (["invoiced", "void"].includes(cur.status)) throw pre(`Estimate is already ${cur.status}.`);
        if (cur.send_lock_until && Date.parse(cur.send_lock_until) > clock()) throw pre("This estimate is being sent right now. Wait a moment, then refresh.");
        const patch = { status: ["accepted", "declined"].includes(cur.status) ? cur.status : "sent", sent_at: cur.sent_at || now, last_sent_at: now, send_lock_until: iso(clock() + SEND_LOCK_MS) };
        tx.update(ref, patch);
        return { ...cur, ...patch };
      });
      const channels = payload.channels || { email: true, sms: false };
      const url = publicUrl("estimate", claim.public_token);
      let delivery = null;
      try {
        delivery = (channels.email || channels.sms) ? await deliver(accountId, { kind: "estimate", doc: claim, channels }) : { url };
      } finally {
        await ref.update({ send_lock_until: null, ...(delivery ? { last_delivery: { email: delivery.email || null, sms: delivery.sms || null, at: now } } : {}) });
      }
      return { ok: true, url: delivery.url, delivery };
    }
    if (action === "void") {
      if (est.status === "invoiced") throw pre("This estimate was already turned into an invoice.");
      await col("estimate").doc(id).set({ ...strip(est), status: "void" });
      return { ok: true };
    }
    if (action === "mark_accepted") {
      if (!["draft", "sent", "declined", "expired"].includes(est.status)) throw pre(`Estimate is ${est.status}.`);
      await col("estimate").doc(id).set({ ...strip(est), status: "accepted", accepted_at: now, accepted_by: "staff" });
      return { ok: true };
    }
    if (action === "convert") {
      if (est.status === "invoiced") throw pre("This estimate was already turned into an invoice.");
      if (est.status === "void") throw pre("A void estimate cannot be invoiced.");
      const settings = await getSettings(accountId);
      const number = await nextNumber(accountId, "invoice");
      const inv = {
        account_id: accountId, customer_name: est.customer_name, customer_email: est.customer_email || "", customer_phone: est.customer_phone || "", contact_id: est.contact_id || null,
        title: est.title === "Estimate" ? "Invoice" : est.title, items: est.items, discount_percent: est.discount_percent || 0,
        tax_rate_id: est.tax_rate_id || null, tax_name: est.tax_name || "", tax_percent: est.tax_percent || 0, coupon_code: est.coupon_code || null, coupon_id: est.coupon_id || null,
        subtotal_cents: est.subtotal_cents, discount_cents: est.discount_cents, coupon_discount_cents: est.coupon_discount_cents || 0, tax_cents: est.tax_cents, total_cents: est.total_cents,
        notes: est.notes || "", currency: est.currency || "usd", issue_date: today(), due_date: addDays(today(), termsDays(settings)),
        status: "draft", number, public_token: token(), reminders_sent: [], estimate_id: id, created_at: now,
      };
      const ref = await col("invoice").add(inv);
      await col("estimate").doc(id).set({ ...strip(est), status: "invoiced", invoice_id: ref.id, invoiced_at: now });
      let delivery = null;
      if (payload.send) delivery = (await invoiceAction(accountId, ref.id, "send", { channels: payload.channels || { email: true } })).delivery;
      return { ok: true, invoice_id: ref.id, number, delivery };
    }
    throw bad("Unknown action.");
  }

  async function expireEstimates(nowMs = clock()) {
    const snap = await col("estimate").where("status", "==", "sent").limit(3000).get();
    const day = iso(nowMs).slice(0, 10);
    let n = 0;
    for (const d of snap.docs) {
      if (!(d.data().expires_on && d.data().expires_on < day)) continue;
      // Re-check inside a transaction: the customer may have just accepted or declined it.
      const ref = col("estimate").doc(d.id);
      const expired = await db.runTransaction(async (tx) => {
        const cur = await tx.get(ref);
        if (!cur.exists || cur.data().status !== "sent") return false;
        tx.set(ref, { status: "expired", expired_at: iso(nowMs) }, { merge: true });
        return true;
      });
      if (expired) n++;
    }
    return n;
  }

  // ---------------------------------------------------------- transactions ----
  async function recordManual(accountId, input) {
    const amount = cents(input.amount_cents, "Amount");
    if (amount <= 0) throw bad("Amount must be greater than zero.");
    const method = ["cash", "cheque", "bank_transfer", "other"].includes(input.method) ? input.method : "other";
    const status = input.status === "pending" ? "pending" : "succeeded";
    return recordTx({
      account_id: accountId, source: "manual", source_id: null, description: str(input.description, 200) || "Manual payment",
      customer_name: str(input.customer_name, 120), contact_id: input.contact_id ? String(input.contact_id).slice(0, 64) : null, amount_cents: amount, status, method, mode: "manual", created_at: iso(clock()),
    });
  }

  async function refund(accountId, txId, { amountCents = null, reason = "" } = {}) {
    const tx = await getOwned("transaction", accountId, txId);
    if (!["succeeded", "partially_refunded"].includes(tx.status)) throw pre("Only succeeded payments can be refunded.");
    const already = Number(tx.refunded_cents || 0);
    const left = tx.amount_cents - already;
    const amount = amountCents == null || amountCents === "" ? left : cents(amountCents, "Refund amount");
    if (!(amount > 0 && amount <= left)) throw bad(`You can refund up to ${money(left)}.`);
    let refundId = null;
    if (tx.mode === "stripe") {
      if (!stripeReady()) throw pre("Stripe is not configured on the server, so this payment cannot be refunded here. Refund it in your Stripe dashboard.");
      const conn = await connection(accountId);
      if (conn.mode !== "stripe" || !conn.account_id) throw pre("Reconnect Stripe to refund this payment, or refund it in your Stripe dashboard.");
      if (!tx.provider_payment_intent && !tx.provider_charge_id) throw pre("Stripe hasn't confirmed this payment's details yet. Try again in a minute, or refund it in your Stripe dashboard.");
      const r = await stripe.refund(conn.account_id, { paymentIntent: tx.provider_payment_intent || null, chargeId: tx.provider_charge_id || null, amount: amount === tx.amount_cents ? null : amount });
      if (!r.ok) throw pre("Stripe could not refund this payment.");
      refundId = r.id;
    } else if (tx.provider_charge_id) {
      const r = await provider.refund({ chargeId: tx.provider_charge_id, amount });
      refundId = r.id || null;
    }
    const refunded = already + amount;
    const status = refunded >= tx.amount_cents ? "refunded" : "partially_refunded";
    await col("transaction").doc(txId).set({ ...strip(tx), status, refunded_cents: refunded, refunded_at: iso(clock()), refund_reason: str(reason, 200), refund_ids: [...(tx.refund_ids || []), refundId].filter(Boolean) });
    if (tx.source === "invoice" && tx.source_id) {
      const inv = await col("invoice").doc(tx.source_id).get();
      if (inv.exists && inv.data().account_id === accountId) await col("invoice").doc(tx.source_id).set({ ...inv.data(), status });
    }
    return { ok: true, status, refunded_cents: refunded };
  }

  // ---------------------------------------------------------- subscriptions ----
  async function cancelSubscription(accountId, id, { atPeriodEnd = false } = {}) {
    const sub = await getOwned("subscription", accountId, id);
    if (["canceled"].includes(sub.status)) throw pre("This subscription is already canceled.");
    if (sub.mode === "stripe" && sub.stripe_subscription_id) {
      if (!stripeReady()) throw pre("Stripe is not configured on the server. Cancel this subscription in your Stripe dashboard.");
      const conn = await connection(accountId);
      if (atPeriodEnd) await stripe.setCancelAtPeriodEnd(conn.account_id, sub.stripe_subscription_id, true);
      else await stripe.cancelSubscriptionNow(conn.account_id, sub.stripe_subscription_id);
    }
    const now = iso(clock());
    const next = atPeriodEnd && ["active", "trialing"].includes(sub.status)
      ? { ...strip(sub), cancel_at_period_end: true, cancel_requested_at: now }
      : { ...strip(sub), status: "canceled", canceled_at: now, ended_at: now, cancel_at_period_end: false };
    await col("subscription").doc(id).set(next);
    await subscriptionWritten(id, sub, next);
    return { ok: true, status: next.status, cancel_at_period_end: Boolean(next.cancel_at_period_end) };
  }

  async function resumeSubscription(accountId, id) {
    const sub = await getOwned("subscription", accountId, id);
    if (!sub.cancel_at_period_end || sub.status === "canceled") throw pre("Only a subscription set to cancel at period end can be resumed.");
    if (sub.mode === "stripe" && sub.stripe_subscription_id) {
      if (!stripeReady()) throw pre("Stripe is not configured on the server.");
      const conn = await connection(accountId);
      await stripe.setCancelAtPeriodEnd(conn.account_id, sub.stripe_subscription_id, false);
    }
    await col("subscription").doc(id).set({ ...strip(sub), cancel_at_period_end: false, cancel_requested_at: null });
    return { ok: true };
  }

  function newSubscription({ accountId, product, item, customer, mode, extra = {} }) {
    const nowMs = clock();
    const trialDays = Number(product.trial_days || 0);
    const anchor = trialDays > 0 ? nowMs + trialDays * DAY : nowMs;
    const interval = product.interval;
    const count = product.interval_count || 1;
    const first = trialDays > 0 ? anchor : nthPeriod(anchor, interval, count, 1);
    return {
      account_id: accountId, product_id: product.id, product_name: product.name, customer_name: customer.name, customer_email: customer.email, customer_phone: customer.phone || "",
      contact_id: customer.contact_id || null, price_cents: item.price_cents, interval, interval_count: count, currency: "usd",
      status: trialDays > 0 ? "trialing" : "active", mode, anchor_at: iso(anchor), cycles: trialDays > 0 ? 0 : 1,
      current_period_start: iso(nowMs), current_period_end: iso(first), next_billing_at: iso(first),
      cancel_at_period_end: false, retry_count: 0, next_retry_at: null, created_at: iso(nowMs), ...extra,
    };
  }

  /**
   * Test-mode renewals + dunning (Stripe-mode subscriptions are renewed by Stripe and synced by the webhook).
   * Due = active/trialing with next_billing_at <= now, or past_due with next_retry_at <= now.
   */
  async function renewSubscriptions(nowMs = clock()) {
    const out = [];
    const cache = new Map();
    for (const status of ["active", "trialing", "past_due"]) {
      const snap = await col("subscription").where("status", "==", status).limit(3000).get();
      for (const d of snap.docs) {
        const sub = { id: d.id, ...d.data() };
        if (sub.mode === "stripe") continue;
        const dueAt = status === "past_due" ? sub.next_retry_at : sub.next_billing_at;
        if (!dueAt || Date.parse(dueAt) > nowMs) continue;
        if (!cache.has(sub.account_id)) cache.set(sub.account_id, await getSettings(sub.account_id));
        const settings = cache.get(sub.account_id);
        if (sub.cancel_at_period_end) {
          const ended = { ...strip(sub), status: "canceled", canceled_at: iso(nowMs), ended_at: sub.next_billing_at, cancel_at_period_end: false };
          await col("subscription").doc(sub.id).set(ended);
          await subscriptionWritten(sub.id, sub, ended);
          out.push({ id: sub.id, result: "canceled_at_period_end" });
          continue;
        }
        const cycle = sub.cycles || 0;
        const charge = await provider.charge({
          customerId: null, paymentMethodId: null, behavior: sub.mock_behavior || "ok", amount: sub.price_cents, currency: sub.currency || "usd",
          description: `${sub.product_name} subscription`, idempotencyKey: `paysub:${sub.id}:${cycle}:${sub.retry_count || 0}`,
        });
        const txBase = {
          account_id: sub.account_id, source: "subscription", source_id: sub.id, description: `${sub.product_name} - renewal`, customer_name: sub.customer_name, customer_email: sub.customer_email || "",
          contact_id: sub.contact_id || null, amount_cents: sub.price_cents, method: sub.card_label || "card", mode: "test", created_at: iso(nowMs),
        };
        if (charge.ok) {
          await recordTx({ ...txBase, status: "succeeded", provider_charge_id: charge.id });
          const anchor = Date.parse(sub.anchor_at || sub.created_at);
          const cycles = cycle + 1;
          const periodStart = sub.next_billing_at;
          const next = nthPeriod(anchor, sub.interval, sub.interval_count || 1, cycles);
          await col("subscription").doc(sub.id).set({ ...strip(sub), status: "active", cycles, current_period_start: periodStart, current_period_end: iso(next), next_billing_at: iso(next), retry_count: 0, next_retry_at: null, last_payment_at: iso(nowMs), last_failure: null });
          out.push({ id: sub.id, result: "paid" });
        } else {
          await recordTx({ ...txBase, status: "failed", failure_message: charge.failure_message || "Payment failed." });
          const retries = (sub.retry_count || 0) + 1;
          const plan = settings.subscriptions.retry_days;
          if (retries > plan.length) {
            const final = settings.subscriptions.final_action === "unpaid" ? "unpaid" : "canceled";
            const ended = { ...strip(sub), status: final, retry_count: retries, next_retry_at: null, last_failure: charge.failure_message || "Payment failed.", ...(final === "canceled" ? { canceled_at: iso(nowMs), ended_at: iso(nowMs) } : {}) };
            await col("subscription").doc(sub.id).set(ended);
            await subscriptionWritten(sub.id, sub, ended);
            out.push({ id: sub.id, result: final });
          } else {
            await col("subscription").doc(sub.id).set({ ...strip(sub), status: "past_due", retry_count: retries, next_retry_at: iso(nowMs + plan[retries - 1] * DAY), past_due_since: sub.past_due_since || iso(nowMs), last_failure: charge.failure_message || "Payment failed." });
            out.push({ id: sub.id, result: "past_due" });
          }
        }
      }
    }
    return out;
  }

  // -------------------------------------------------------------- coupons ----
  async function redeemCoupon(couponId) {
    if (!couponId) return;
    const ref = col("coupon").doc(couponId);
    await db.runTransaction(async (tx) => {
      const snap = await tx.get(ref);
      if (!snap.exists) return;
      const d = snap.data();
      tx.set(ref, { ...d, uses: Number(d.uses || 0) + 1, last_used_at: iso(clock()) });
    });
  }

  // ---------------------------------------------------------------- stats ----
  async function stats(accountId) {
    const [tx, invoices, subs] = await Promise.all([list("transaction", accountId), list("invoice", accountId), list("subscription", accountId)]);
    const ok = tx.filter((t) => ["succeeded", "partially_refunded"].includes(t.status));
    const monthStart = `${today().slice(0, 7)}-01`;
    const live = subs.filter((s) => ["active", "trialing", "past_due"].includes(s.status));
    return {
      gross_cents: ok.reduce((s, t) => s + t.amount_cents - Number(t.refunded_cents || 0), 0),
      month_cents: ok.filter((t) => (t.created_at || "") >= monthStart).reduce((s, t) => s + t.amount_cents - Number(t.refunded_cents || 0), 0),
      transactions: ok.length,
      outstanding_cents: invoices.filter((i) => i.status === "sent").reduce((s, i) => s + i.total_cents, 0),
      draft_cents: invoices.filter((i) => i.status === "draft").reduce((s, i) => s + i.total_cents, 0),
      overdue: invoices.filter((i) => i.status === "sent" && i.due_date && i.due_date < today()).length,
      active_subscriptions: live.length,
      mrr_cents: live.filter((s) => s.status !== "past_due").reduce((s, x) => s + monthlyValue(x.price_cents, x.interval, x.interval_count), 0),
    };
  }

  // -------------------------------------------------------- public checkout ----
  const PUBLIC_TYPES = ["invoice", "link", "estimate"];

  async function findByToken(type, tokenValue) {
    const snap = await col(type).where("public_token", "==", String(tokenValue || "")).limit(1).get();
    if (snap.empty) throw bad("This payment page does not exist.");
    const d = snap.docs[0];
    const doc = { id: d.id, ...d.data() };
    if (type === "invoice" && doc.status === "recurring") throw bad("This payment page does not exist.");
    return doc;
  }

  function linkTotals(doc, coupon) {
    return computeTotals(doc.items, { coupon, taxPercent: doc.tax_percent || 0 });
  }

  async function getPublic(type, tokenValue, { couponCode = null } = {}) {
    if (!PUBLIC_TYPES.includes(type)) throw bad("Unknown payment page.");
    const doc = await findByToken(type, tokenValue);
    const settings = await getSettings(doc.account_id);
    const conn = await connection(doc.account_id, settings);
    const business = await businessFor(doc.account_id, settings);
    let totals = { subtotal_cents: doc.subtotal_cents, discount_cents: doc.discount_cents || 0, tax_cents: doc.tax_cents || 0, total_cents: doc.total_cents };
    let coupon = null;
    if (type === "link" && couponCode) {
      if (!doc.allow_coupons) throw pre("Coupons cannot be used on this payment.");
      const c = await usableCoupon(doc.account_id, couponCode);
      totals = linkTotals(doc, c);
      coupon = { code: c.code, name: c.name, discount_cents: totals.coupon_discount_cents };
    }
    let recurring = [];
    if (type === "link") {
      for (const item of doc.items.filter((i) => i.product_id)) {
        const p = await col("product").doc(item.product_id).get();
        if (p.exists && p.data().account_id === doc.account_id && p.data().interval !== "one_time") recurring.push({ name: p.data().name, interval: p.data().interval, interval_count: p.data().interval_count || 1, trial_days: p.data().trial_days || 0 });
      }
    }
    const status = type === "link" ? (doc.is_active ? "open" : "inactive")
      : type === "estimate" && doc.status === "sent" && doc.expires_on && doc.expires_on < today() ? "expired" : doc.status;
    return {
      type, business_name: business.name, business_email: business.email, business_phone: business.phone,
      title: doc.title || doc.name, description: doc.description || "", number: doc.number || null, customer_name: doc.customer_name || null,
      items: doc.items, ...totals, tax_name: doc.tax_name || "", coupon: coupon || (doc.coupon_code ? { code: doc.coupon_code, discount_cents: doc.coupon_discount_cents || 0 } : null),
      currency: doc.currency || "usd", status, due_date: doc.due_date || null, expires_on: doc.expires_on || null, notes: doc.notes || "",
      payments_ready: conn.connected && (conn.mode === "test" || conn.server_ready),
      mode: conn.mode, test_mode: conn.mode !== "stripe" || !conn.livemode,
      allow_coupons: type === "link" ? Boolean(doc.allow_coupons) : false, collect_phone: Boolean(doc.collect_phone),
      recurring: recurring.length > 0, recurring_items: recurring,
      accepted_at: doc.accepted_at || null, accepted_name: doc.accepted_name || null, invoice_paid_at: doc.paid_at || null,
      test_cards: conn.mode === "test" ? [{ number: "4242 4242 4242 4242", note: "Succeeds" }, { number: "4000 0000 0000 0002", note: "Declined" }, { number: "4000 0000 0000 9995", note: "Insufficient funds" }] : [],
    };
  }

  function payable(type, doc) {
    if (type === "invoice" && ["paid", "void", "refunded", "partially_refunded"].includes(doc.status)) throw pre(`This invoice is ${doc.status.replace("_", " ")}.`);
    if (type === "invoice" && doc.status === "draft") throw pre("This invoice has not been sent yet.");
    if (type === "link" && !doc.is_active) throw pre("This payment link is no longer active.");
    if (type === "estimate") throw bad("Estimates are accepted, not paid. Accept it to get an invoice.");
  }

  function cleanPayer(type, doc, payer = {}) {
    const email = type === "invoice" ? (doc.customer_email || str(payer.email, 200).toLowerCase()) : str(payer.email, 200).toLowerCase();
    if (type === "link" && !EMAIL_RE.test(email)) throw bad("Enter your email address.");
    const phone = str(payer.phone, 30);
    if (phone && !/^\+?[\d\s().-]{6,30}$/.test(phone)) throw bad("Enter a valid phone number.");
    return { email, phone, name: type === "invoice" ? doc.customer_name : (str(payer.name, 120) || email) };
  }

  /**
   * Shared "it was paid" bookkeeping for test-mode payments and Stripe Checkout completions.
   * Idempotent when `txId` is given (Stripe: the Checkout Session id).
   */
  /** The payer as a contact of the sub-account (matched by email, else created), so payment workflows fire for them. */
  async function payerContactId(accountId, payer) {
    const email = String(payer?.email || "").trim().toLowerCase();
    if (!email || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) return null;
    try {
      const snap = await db.collection("Contact").where("sub_account_id", "==", accountId).where("email", "==", email).limit(1).get();
      if (!snap.empty) return snap.docs[0].id;
      const [first, ...rest] = String(payer.name || "").trim().split(/\s+/).filter(Boolean);
      const now = iso(clock());
      const sub = await db.collection("SubAccount").doc(accountId).get().catch(() => null);
      const ref = await db.collection("Contact").add({
        first_name: first || email.split("@")[0], last_name: rest.join(" "), email, phone: String(payer.phone || "").slice(0, 40),
        status: "customer", source: "Payment", sub_account_id: accountId,
        ...(sub?.exists && sub.data()?.agency_id ? { agency_id: sub.data().agency_id } : {}),
        created_date: now, updated_date: now,
      });
      return ref.id;
    } catch (err) {
      console.warn("[payments] could not match the payer to a contact:", err.message);
      return null;
    }
  }

  async function markPaid({ type, doc, amount, payer, method, mode, couponId = null, chargeId = null, paymentIntent = null, txId = null, stripeSub = null, mockBehavior = null }) {
    // Claim the payment atomically: the success page (confirmCheckout) and Stripe's webhook can both arrive at
    // once, and only one of them may record it (and create the subscription).
    if (txId) {
      try {
        await col("transaction").doc(txId).create({ account_id: doc.account_id, status: "processing", created_at: iso(clock()) });
      } catch {
        return { duplicate: true, id: txId };
      }
    }
    try {
      return await recordPaid({ type, doc, amount, payer, method, mode, couponId, chargeId, paymentIntent, txId, stripeSub, mockBehavior });
    } catch (err) {
      if (txId) await col("transaction").doc(txId).delete().catch(() => {}); // let the retry record it
      throw err;
    }
  }

  async function recordPaid({ type, doc, amount, payer, method, mode, couponId, chargeId, paymentIntent, txId, stripeSub, mockBehavior }) {
    const now = iso(clock());
    const contactId = doc.contact_id || (await payerContactId(doc.account_id, payer));
    if (contactId && !doc.contact_id) doc = { ...doc, contact_id: contactId };
    const tx = await recordTx({
      id: txId || undefined,
      account_id: doc.account_id, source: type, source_id: doc.id, description: type === "invoice" ? `${doc.number} - ${doc.title || "Invoice"}` : doc.title || doc.name,
      customer_name: payer.name, customer_email: payer.email || "", customer_phone: payer.phone || "", contact_id: doc.contact_id || null,
      amount_cents: amount, method, status: "succeeded", mode, provider_charge_id: chargeId, provider_payment_intent: paymentIntent, coupon_id: couponId, created_at: now,
    });
    if (type === "invoice") {
      const cur = await col("invoice").doc(doc.id).get();
      const curData = cur.exists ? cur.data() : null;
      if (curData?.status === "paid" && curData.transaction_id && curData.transaction_id !== tx.id) {
        // Paid twice (e.g. two Stripe Checkout tabs): keep the first payment on the invoice, flag this one for a refund.
        await col("transaction").doc(tx.id).update({ duplicate_payment: true, needs_refund: true, duplicate_of: curData.transaction_id });
        return { ok: true, id: tx.id, duplicate_payment: true };
      }
      await col("invoice").doc(doc.id).set({ ...(cur.exists ? cur.data() : strip(doc)), status: "paid", paid_at: now, paid_via: method, transaction_id: tx.id, ...(contactId ? { contact_id: (cur.exists && cur.data().contact_id) || contactId } : {}) });
    } else if (type === "link") {
      for (const item of doc.items.filter((i) => i.product_id)) {
        const prod = await col("product").doc(item.product_id).get();
        if (!prod.exists || prod.data().account_id !== doc.account_id || prod.data().interval === "one_time") continue;
        const product = { id: item.product_id, ...prod.data() };
        const unit = Math.round(item.unit_cents * item.qty * (1 + (doc.tax_percent || 0) / 100));
        const extra = { source_link_id: doc.id, first_transaction_id: tx.id };
        if (mode === "stripe") Object.assign(extra, { stripe_subscription_id: stripeSub?.id || null, stripe_customer_id: stripeSub?.customer || null });
        else Object.assign(extra, { mock_behavior: mockBehavior || "ok", card_label: method });
        const row = newSubscription({ accountId: doc.account_id, product, item: { price_cents: unit }, customer: { ...payer, contact_id: doc.contact_id || null }, mode, extra });
        const subRef = await col("subscription").add(row);
        await subscriptionWritten(subRef.id, null, row);
      }
    }
    if (couponId) await redeemCoupon(couponId);
    return { ok: true, id: tx.id };
  }

  /** Test-mode payment (mock provider). Only Stripe's published test cards are accepted. */
  async function publicPay(type, tokenValue, { card, payer = {} } = {}) {
    if (!["invoice", "link"].includes(type)) throw bad("Unknown payment page.");
    const doc = await findByToken(type, tokenValue);
    const conn = await connection(doc.account_id);
    if (conn.mode === "stripe" && conn.connected) throw pre("This business takes card payments through Stripe Checkout. Reload the page and use Pay with Stripe.");
    if (!conn.connected) throw pre("This business has not finished setting up payments.");
    payable(type, doc);
    const digits = core.digitsOnly(card?.number || "");
    if (!core.TEST_CARDS[digits]) throw bad("Test mode only accepts Stripe test cards, for example 4242 4242 4242 4242. No real card is charged.");
    const v = core.validateCard(card || {}, clock());
    if (!v.ok) throw bad(v.error);
    const who = cleanPayer(type, doc, payer);

    let coupon = null;
    let amount = doc.total_cents;
    if (type === "link" && payer.coupon_code) {
      if (!doc.allow_coupons) throw pre("Coupons cannot be used on this payment.");
      coupon = await usableCoupon(doc.account_id, payer.coupon_code);
      amount = linkTotals(doc, coupon).total_cents;
    }

    // Invoices: re-check the status and claim a short payment lock in one transaction, so a double submit (or a
    // second tab) cannot charge an invoice twice or pay one that was paid a moment ago.
    const lockRef = type === "invoice" ? col("invoice").doc(doc.id) : null;
    if (lockRef) {
      await db.runTransaction(async (tx) => {
        const snap = await tx.get(lockRef);
        if (!snap.exists) throw bad("This payment page does not exist.");
        const cur = snap.data();
        payable("invoice", cur);
        if (cur.pay_lock_until && Date.parse(cur.pay_lock_until) > clock()) throw pre("A payment for this invoice is already being processed. Refresh the page in a moment.");
        tx.update(lockRef, { pay_lock_until: iso(clock() + PAY_LOCK_MS) });
      });
    }
    try {
      const attachFail = core.attachFailure(v.card.behavior);
      const out = attachFail
        ? { ok: false, failure_message: attachFail.message }
        : await provider.charge({
          customerId: null, paymentMethodId: null, behavior: v.card.behavior, amount, currency: "usd",
          description: doc.title || doc.name, idempotencyKey: payer.idempotency_key ? `${type}:${doc.id}:${str(payer.idempotency_key, 80)}` : `${type}:${doc.id}:${tokenValue}:${v.card.last4}:${clock()}`,
          connectedAccount: conn.account_id,
        });
      const method = `${v.card.brand} •••• ${v.card.last4}`;
      if (!out.ok) {
        await recordTx({
          account_id: doc.account_id, source: type, source_id: doc.id, description: doc.title || doc.name, customer_name: who.name, customer_email: who.email,
          amount_cents: amount, method, status: "failed", mode: "test", failure_message: out.failure_message, created_at: iso(clock()),
        });
        throw pre(out.failure_message || "Your card was declined.");
      }
      // With the page's idempotency key, a retried / double submit gets the same charge back and records it once.
      const txId = payer.idempotency_key && out.id ? `test_${String(out.id).replace(/[^A-Za-z0-9_-]/g, "")}` : null;
      await markPaid({ type, doc, amount, payer: who, method, mode: "test", couponId: coupon?.id || (type === "invoice" ? doc.coupon_id : null), chargeId: out.id, txId, mockBehavior: v.card.behavior });
      return { ok: true, amount_cents: amount, receipt: out.id };
    } finally {
      if (lockRef) await lockRef.update({ pay_lock_until: null }).catch(() => {});
    }
  }

  /** Stripe mode: create a Checkout Session on the connected account and return its URL. */
  async function createCheckout(type, tokenValue, { payer = {}, origin = null } = {}) {
    if (!["invoice", "link"].includes(type)) throw bad("Unknown payment page.");
    const doc = await findByToken(type, tokenValue);
    const conn = await connection(doc.account_id);
    if (conn.mode !== "stripe" || !conn.connected) throw pre("This business has not connected Stripe yet.");
    if (!stripeReady()) throw pre("Online payments are temporarily unavailable. Please contact the business.");
    payable(type, doc);
    // Invoices: a second click / second tab reuses the open Checkout Session instead of opening another one that
    // could be paid as well. A session that was already completed means the invoice is paid.
    if (type === "invoice" && doc.checkout_session_id && Date.parse(doc.checkout_session_expires_at || "") > clock() && stripe.retrieveCheckoutSession) {
      const prev = await stripe.retrieveCheckoutSession(conn.account_id, doc.checkout_session_id).catch(() => null);
      if (prev && (prev.status === "complete" || prev.payment_status === "paid")) {
        await applyCheckoutSession(prev, conn.account_id).catch(() => null);
        throw pre("This invoice has already been paid.");
      }
      if (prev && prev.status === "open" && prev.url) return { ok: true, url: prev.url, session_id: prev.id, reused: true };
    }
    const who = cleanPayer(type, doc, payer);
    const back = publicUrl(type, tokenValue, origin);
    const meta = { app: "nirantar", account_id: doc.account_id, source_type: type, source_id: doc.id, payer_name: who.name.slice(0, 120), payer_phone: who.phone };
    let coupon = null;
    if (type === "link" && payer.coupon_code) {
      if (!doc.allow_coupons) throw pre("Coupons cannot be used on this payment.");
      coupon = await usableCoupon(doc.account_id, payer.coupon_code);
      meta.coupon_id = coupon.id;
    } else if (type === "invoice" && doc.coupon_id) meta.coupon_id = doc.coupon_id;

    const params = {
      success_url: `${back}?checkout=success&session_id={CHECKOUT_SESSION_ID}`, cancel_url: `${back}?checkout=canceled`,
      customer_email: who.email || undefined, client_reference_id: `${type}_${doc.id}`, metadata: meta,
    };
    const recurringItems = [];
    if (type === "link") {
      for (const item of doc.items) {
        if (!item.product_id) continue;
        const p = await col("product").doc(item.product_id).get();
        if (p.exists && p.data().account_id === doc.account_id && p.data().interval !== "one_time") recurringItems.push({ item, product: p.data() });
      }
    }
    if (recurringItems.length) {
      const taxMul = 1 + (doc.tax_percent || 0) / 100;
      params.mode = "subscription";
      params.line_items = doc.items.map((item) => {
        const rec = recurringItems.find((r) => r.item === item);
        return {
          quantity: item.qty,
          price_data: { currency: "usd", unit_amount: Math.round(item.unit_cents * taxMul), product_data: { name: item.name }, ...(rec ? { recurring: { interval: rec.product.interval, interval_count: rec.product.interval_count || 1 } } : {}) },
        };
      });
      const trial = Math.max(...recurringItems.map((r) => Number(r.product.trial_days || 0)));
      params.subscription_data = { metadata: meta, ...(trial > 0 ? { trial_period_days: trial } : {}) };
      if (coupon) {
        const c = await stripe.createCoupon(conn.account_id, coupon.type === "percent" ? { percentOff: coupon.value, name: coupon.code } : { amountOffCents: coupon.value, name: coupon.code });
        params.discounts = [{ coupon: c.id }];
      }
    } else {
      const totals = type === "link" ? linkTotals(doc, coupon) : { total_cents: doc.total_cents };
      if (!(totals.total_cents >= 50)) throw pre("The amount is too small to pay by card.");
      params.mode = "payment";
      params.line_items = [{ quantity: 1, price_data: { currency: doc.currency || "usd", unit_amount: totals.total_cents, product_data: { name: type === "invoice" ? `${doc.title || "Invoice"} ${doc.number}` : doc.name, description: doc.items.map((i) => `${i.name} x ${i.qty}`).join(", ").slice(0, 400) || undefined } } }];
      params.payment_intent_data = { metadata: meta, description: type === "invoice" ? `Invoice ${doc.number}` : doc.name };
    }
    const s = await stripe.createCheckoutSession(conn.account_id, params);
    if (type === "invoice") {
      // Stripe Checkout Sessions stay open for 24 hours; reuse this one for 23.
      await col("invoice").doc(doc.id).update({ checkout_session_id: s.id, checkout_session_expires_at: iso(clock() + 23 * 3600000) }).catch(() => {});
    }
    return { ok: true, url: s.url, session_id: s.id };
  }

  /** Apply a completed Checkout Session (from the webhook or the return-page confirmation). */
  async function applyCheckoutSession(session, eventAccount) {
    const meta = session.metadata || {};
    if (meta.app !== "nirantar" || !COLL[meta.source_type] || !meta.account_id) return { ignored: "not ours" };
    const settings = await getSettings(meta.account_id);
    // A connected account can only settle its own sub-account's documents.
    if (!settings.stripe?.account_id || settings.stripe.account_id !== eventAccount) return { ignored: "account mismatch" };
    if (session.payment_status !== "paid" && session.payment_status !== "no_payment_required") return { pending: true };
    const snap = await col(meta.source_type).doc(meta.source_id).get();
    if (!snap.exists || snap.data().account_id !== meta.account_id) return { ignored: "document missing" };
    const doc = { id: snap.id, ...snap.data() };
    const payer = { name: meta.payer_name || session.customer_details?.name || session.customer_details?.email || "", email: (session.customer_details?.email || session.customer_email || "").toLowerCase(), phone: meta.payer_phone || session.customer_details?.phone || "" };
    const sub = session.subscription ? { id: typeof session.subscription === "string" ? session.subscription : session.subscription.id, customer: typeof session.customer === "string" ? session.customer : session.customer?.id } : null;
    const pi = typeof session.payment_intent === "string" ? session.payment_intent : session.payment_intent?.id || null;
    return markPaid({
      type: meta.source_type, doc, amount: Number(session.amount_total || 0), payer, method: "Stripe Checkout", mode: "stripe",
      couponId: meta.coupon_id || null, paymentIntent: pi, txId: `stripe_${session.id}`, stripeSub: sub,
    });
  }

  async function confirmCheckout(type, tokenValue, sessionId) {
    if (!/^cs_[A-Za-z0-9_]+$/.test(String(sessionId || ""))) throw bad("Invalid checkout session.");
    const doc = await findByToken(type, tokenValue);
    const conn = await connection(doc.account_id);
    if (conn.mode !== "stripe" || !stripeReady()) return { status: doc.status };
    const session = await stripe.retrieveCheckoutSession(conn.account_id, sessionId);
    if (session.metadata?.source_id !== doc.id) throw bad("This checkout belongs to another payment.");
    const r = await applyCheckoutSession(session, conn.account_id);
    return { ok: true, paid: Boolean(r.ok || r.duplicate), pending: Boolean(r.pending), amount_cents: Number(session.amount_total || 0), receipt: pi(session) };
  }
  const pi = (s) => (typeof s.payment_intent === "string" ? s.payment_intent : s.payment_intent?.id || s.subscription || s.id);

  /** Public estimate acceptance / decline. */
  async function estimateRespond(tokenValue, { accept, name = "", reason = "" }) {
    const est = await findByToken("estimate", tokenValue);
    if (!["sent", "draft"].includes(est.status) && !(accept && est.status === "declined")) {
      if (est.status === "accepted" || est.status === "invoiced") throw pre("This estimate was already accepted.");
      throw pre(`This estimate is ${est.status}.`);
    }
    if (est.status === "draft") throw pre("This estimate has not been sent yet.");
    if (est.expires_on && est.expires_on < today()) throw pre("This estimate has expired. Ask the business for a new one.");
    const signer = str(name, 120);
    if (accept && !signer) throw bad("Type your full name to accept.");
    const now = iso(clock());
    await col("estimate").doc(est.id).set(accept
      ? { ...strip(est), status: "accepted", accepted_at: now, accepted_name: signer, accepted_by: "customer" }
      : { ...strip(est), status: "declined", declined_at: now, declined_reason: str(reason, 500) });
    return { ok: true, status: accept ? "accepted" : "declined" };
  }

  // ------------------------------------------------------------- webhook ----
  async function handleStripeEvent(event) {
    if (!event?.id || !event.type) throw bad("Malformed event.");
    const ref = db.collection("PayWebhookEvent").doc(event.id);
    try {
      await ref.create({ type: event.type, account: event.account || null, received_at: iso(clock()) });
    } catch {
      return { duplicate: true };
    }
    try {
      return await processStripeEvent(event);
    } catch (err) {
      // Processing failed: forget the event so Stripe's retry is handled instead of dropped as a duplicate.
      await ref.delete().catch(() => {});
      throw err;
    }
  }

  async function processStripeEvent(event) {
    const obj = event.data?.object || {};
    const acct = event.account || null;
    const subByStripeId = async (sid) => {
      if (!sid) return null;
      const snap = await col("subscription").where("stripe_subscription_id", "==", sid).limit(1).get();
      if (snap.empty) return null;
      const s = { id: snap.docs[0].id, ...snap.docs[0].data() };
      const settings = await getSettings(s.account_id);
      return settings.stripe?.account_id === acct ? s : null;
    };
    switch (event.type) {
      case "checkout.session.completed":
      case "checkout.session.async_payment_succeeded":
        return applyCheckoutSession(obj, acct);
      case "invoice.paid":
      case "invoice.payment_succeeded":
      case "invoice.payment_failed": {
        const sid = obj.subscription || obj.parent?.subscription_details?.subscription || null;
        const sub = await subByStripeId(typeof sid === "string" ? sid : sid?.id);
        if (!sub) return { ignored: "unknown subscription" };
        const failed = event.type === "invoice.payment_failed";
        if (!failed && obj.billing_reason === "subscription_create") {
          // Checkout recorded the first payment without a payment intent (Stripe doesn't give one for subscription
          // sessions). Fill in the ids from this invoice so that payment can be refunded and its refunds synced.
          const firstId = sub.first_transaction_id;
          const piId = typeof obj.payment_intent === "string" ? obj.payment_intent : obj.payment_intent?.id || obj.payments?.data?.[0]?.payment?.payment_intent || null;
          const chId = typeof obj.charge === "string" ? obj.charge : obj.charge?.id || null;
          if (firstId && (piId || chId)) {
            await col("transaction").doc(firstId).set({ ...(piId ? { provider_payment_intent: piId } : {}), ...(chId ? { provider_charge_id: chId } : {}) }, { merge: true });
          }
          return { ok: true, skipped: "first payment recorded by checkout" };
        }
        const txId = `stripe_${obj.id}${failed ? `_f${obj.attempt_count || 1}` : ""}`;
        const exists = await col("transaction").doc(txId).get();
        if (!exists.exists) {
          await recordTx({
            id: txId, account_id: sub.account_id, source: "subscription", source_id: sub.id, description: `${sub.product_name} - renewal`, customer_name: sub.customer_name, customer_email: sub.customer_email || "",
            contact_id: sub.contact_id || null, amount_cents: Number(failed ? obj.amount_due : obj.amount_paid) || 0, method: "Stripe", mode: "stripe",
            status: failed ? "failed" : "succeeded", provider_payment_intent: typeof obj.payment_intent === "string" ? obj.payment_intent : null,
            failure_message: failed ? "Stripe could not charge the saved card." : null, created_at: iso(clock()),
          });
        }
        const line = obj.lines?.data?.[0]?.period;
        const end = line?.end ? iso(line.end * 1000) : sub.current_period_end;
        await col("subscription").doc(sub.id).set(failed
          ? { ...strip(sub), status: "past_due", past_due_since: sub.past_due_since || iso(clock()), retry_count: obj.attempt_count || (sub.retry_count || 0) + 1, last_failure: "Payment failed", next_retry_at: obj.next_payment_attempt ? iso(obj.next_payment_attempt * 1000) : null }
          : { ...strip(sub), status: "active", cycles: (sub.cycles || 0) + 1, current_period_start: line?.start ? iso(line.start * 1000) : sub.current_period_start, current_period_end: end, next_billing_at: end, retry_count: 0, next_retry_at: null, last_failure: null, last_payment_at: iso(clock()) });
        return { ok: true };
      }
      case "customer.subscription.updated":
      case "customer.subscription.deleted": {
        const sub = await subByStripeId(obj.id);
        if (!sub) return { ignored: "unknown subscription" };
        const map = { active: "active", trialing: "trialing", past_due: "past_due", unpaid: "unpaid", canceled: "canceled", incomplete_expired: "canceled", incomplete: "incomplete", paused: "paused" };
        const end = obj.items?.data?.[0]?.current_period_end || obj.current_period_end;
        const status = event.type === "customer.subscription.deleted" ? "canceled" : map[obj.status] || sub.status;
        const next = {
          ...strip(sub), status, cancel_at_period_end: Boolean(obj.cancel_at_period_end),
          ...(end ? { current_period_end: iso(end * 1000), next_billing_at: iso(end * 1000) } : {}),
          ...(status === "canceled" ? { canceled_at: sub.canceled_at || iso(clock()), ended_at: obj.ended_at ? iso(obj.ended_at * 1000) : iso(clock()) } : {}),
        };
        await col("subscription").doc(sub.id).set(next);
        await subscriptionWritten(sub.id, sub, next);
        return { ok: true };
      }
      case "charge.refunded": {
        const piId = typeof obj.payment_intent === "string" ? obj.payment_intent : null;
        let snap = piId ? await col("transaction").where("provider_payment_intent", "==", piId).limit(1).get() : { empty: true };
        if (snap.empty && obj.id) snap = await col("transaction").where("provider_charge_id", "==", obj.id).limit(1).get();
        if (snap.empty) return { ignored: "unknown payment" };
        const tx = { id: snap.docs[0].id, ...snap.docs[0].data() };
        const settings = await getSettings(tx.account_id);
        if (settings.stripe?.account_id !== acct) return { ignored: "account mismatch" };
        const refunded = Math.min(Number(obj.amount_refunded || 0), tx.amount_cents);
        if (refunded <= Number(tx.refunded_cents || 0)) return { ok: true, unchanged: true };
        const status = refunded >= tx.amount_cents ? "refunded" : "partially_refunded";
        await col("transaction").doc(tx.id).set({ ...strip(tx), status, refunded_cents: refunded, refunded_at: iso(clock()) });
        if (tx.source === "invoice" && tx.source_id) {
          const inv = await col("invoice").doc(tx.source_id).get();
          if (inv.exists) await col("invoice").doc(tx.source_id).set({ ...inv.data(), status });
        }
        return { ok: true };
      }
      case "charge.dispute.created": {
        // A chargeback: only membership access bought with the payment changes (a failure here lets Stripe retry).
        const piId = typeof obj.payment_intent === "string" ? obj.payment_intent : null;
        const chId = typeof obj.charge === "string" ? obj.charge : obj.charge?.id || null;
        let snap = piId ? await col("transaction").where("provider_payment_intent", "==", piId).limit(1).get() : { empty: true };
        if (snap.empty && chId) snap = await col("transaction").where("provider_charge_id", "==", chId).limit(1).get();
        if (snap.empty) return { ignored: "unknown payment" };
        const tx = { id: snap.docs[0].id, ...snap.docs[0].data() };
        const settings = await getSettings(tx.account_id);
        if (settings.stripe?.account_id !== acct) return { ignored: "account mismatch" };
        await memberships?.paymentDisputed?.(tx.id, tx);
        return { ok: true };
      }
      case "account.updated":
      case "account.application.deauthorized": {
        const id = event.type === "account.updated" ? obj.id : acct;
        if (!id) return { ignored: "no account" };
        const snap = await db.collection("PaySettings").where("stripe_account_id", "==", id).limit(5).get();
        for (const d of snap.docs) {
          const s = d.data();
          const stripeState = event.type === "account.updated"
            ? { ...s.stripe, charges_enabled: Boolean(obj.charges_enabled), payouts_enabled: Boolean(obj.payouts_enabled), business_name: obj.business_profile?.name || s.stripe?.business_name || "" }
            : { connected: false, disconnected_at: iso(clock()), previous_account_id: id };
          await db.collection("PaySettings").doc(d.id).set({ ...s, stripe: stripeState, stripe_account_id: event.type === "account.updated" ? id : null, updated_at: iso(clock()) });
          await mirrorConnection(d.id, stripeState);
        }
        return { ok: true, updated: snap.docs.length };
      }
      default:
        return { ignored: event.type };
    }
  }

  // ------------------------------------------------------- Stripe Connect ----
  /** Mirror a display-only summary onto the SubAccount document (client-locked field: see proposals). */
  async function mirrorConnection(accountId, st) {
    const ref = db.collection("SubAccount").doc(accountId);
    const snap = await ref.get();
    if (!snap.exists) return;
    await ref.set({
      ...snap.data(),
      stripe_connect: st?.connected
        ? { connected: true, account_id: st.account_id, livemode: Boolean(st.livemode), charges_enabled: Boolean(st.charges_enabled), payouts_enabled: Boolean(st.payouts_enabled), connected_at: st.connected_at || iso(clock()) }
        : { connected: false },
    });
  }

  /** Step 1: signed-in admin asks for the Stripe OAuth URL. State is a one-time, 15-minute token. */
  async function stripeConnectUrl(accountId, { uid, redirectUri, returnTo = null }) {
    if (!stripeReady()) throw pre("Stripe is not configured on the server yet. Ask your platform admin to add STRIPE_SECRET_KEY and STRIPE_CONNECT_CLIENT_ID.");
    const state = crypto.randomBytes(24).toString("hex");
    await db.collection("PayConnectState").doc(state).set({ account_id: accountId, uid, return_to: returnTo, created_at: iso(clock()), expires_at: iso(clock() + 15 * 60 * 1000) });
    const settings = await getSettings(accountId);
    const business = await businessFor(accountId, settings);
    return { url: stripe.connectUrl({ state, redirectUri, email: business.email || undefined, businessName: business.name || undefined }) };
  }

  /** Agency (SaaS mode): same Stripe Connect OAuth, but the result is stored on the agency's billing account. */
  async function agencyConnectUrl(billingKey, { uid, redirectUri, returnTo = null, email = "", businessName = "" }) {
    if (!stripeReady()) throw pre("Stripe is not configured on the server yet. Ask your platform admin to add STRIPE_SECRET_KEY and STRIPE_CONNECT_CLIENT_ID.");
    const state = crypto.randomBytes(24).toString("hex");
    await db.collection("PayConnectState").doc(state).set({ billing_key: billingKey, uid, return_to: returnTo, created_at: iso(clock()), expires_at: iso(clock() + 15 * 60 * 1000) });
    return { url: stripe.connectUrl({ state, redirectUri, email: email || undefined, businessName: businessName || undefined }) };
  }

  /** Step 2: Stripe redirects back with ?code&state. Returns { accountId, returnTo, ok, error }. */
  async function stripeConnectCallback({ code, state, error = null }) {
    if (!/^[a-f0-9]{48}$/.test(String(state || ""))) return { ok: false, error: "invalid_state" };
    const ref = db.collection("PayConnectState").doc(state);
    const snap = await ref.get();
    if (!snap.exists) return { ok: false, error: "invalid_state" };
    const st = snap.data();
    await ref.delete();
    if (Date.parse(st.expires_at) < clock()) return { ok: false, error: "expired", accountId: st.account_id, returnTo: st.return_to };
    if (error) return { ok: false, error: String(error).slice(0, 60), accountId: st.account_id, returnTo: st.return_to };
    if (!code || !/^[A-Za-z0-9_]+$/.test(String(code))) return { ok: false, error: "missing_code", accountId: st.account_id, returnTo: st.return_to };
    const res = await stripe.exchangeCode(String(code));
    let info = { charges_enabled: false, payouts_enabled: false, business_name: "" };
    try { info = await stripe.retrieveAccount(res.account_id); } catch (err) { console.warn("[payments] retrieveAccount failed:", err.message); }
    if (st.billing_key) {
      if (!billing?.completeStripeConnect) return { ok: false, error: "unsupported", billingKey: st.billing_key, returnTo: st.return_to };
      await billing.completeStripeConnect(st.billing_key, { account_id: res.account_id, livemode: res.livemode, ...info, connected_by: st.uid || null });
      return { ok: true, billingKey: st.billing_key, returnTo: st.return_to };
    }
    const connected = { connected: true, account_id: res.account_id, livemode: res.livemode, scope: res.scope, ...info, connected_at: iso(clock()), connected_by: st.uid || null };
    await writeSettings(st.account_id, { stripe: connected, stripe_account_id: res.account_id });
    await mirrorConnection(st.account_id, connected);
    return { ok: true, accountId: st.account_id, returnTo: st.return_to };
  }

  async function stripeDisconnect(accountId) {
    const s = await getSettings(accountId);
    if (s.stripe?.connected && s.stripe.account_id) {
      if (stripeReady()) {
        try { await stripe.deauthorize(s.stripe.account_id); } catch (err) { console.warn("[payments] deauthorize failed:", err.message); }
      }
      await writeSettings(accountId, { stripe: { connected: false, disconnected_at: iso(clock()), previous_account_id: s.stripe.account_id }, stripe_account_id: null });
      await mirrorConnection(accountId, null);
      return { ok: true };
    }
    if (billing?.disconnectStripe) await billing.disconnectStripe(billing.subKey(accountId));
    return { ok: true };
  }

  async function mockConnect(accountId) {
    if (stripe?.connectReady) throw pre("Stripe is configured on this server. Use Connect with Stripe instead of test mode.");
    return billing.connectStripe(billing.subKey(accountId), {});
  }

  // --------------------------------------------------------- text-to-pay ----
  /**
   * Contract for other modules (conversations "text-to-pay"):
   * creates a sent invoice (one-time) or a payment link (recurring product) for one contact and
   * returns its public URL. Does not send anything unless `send` channels are given.
   */
  async function createPaymentLinkForContact(accountId, { contactId, amountCents = null, productId = null, description = "", send = null }) {
    const c = await db.collection("Contact").doc(String(contactId || "")).get();
    if (!c.exists || c.data().sub_account_id !== accountId) throw bad("Contact not found in this account.");
    const contact = c.data();
    const name = `${contact.first_name || ""} ${contact.last_name || ""}`.trim() || contact.name || contact.email || contact.phone || "Customer";
    let item;
    let product = null;
    if (productId) {
      const p = await getOwned("product", accountId, String(productId));
      if (p.is_active === false) throw pre("That product is not available to sell.");
      product = p;
      item = { name: p.name, qty: 1, unit_cents: amountCents != null ? cents(amountCents, "Amount") : p.price_cents, product_id: p.id };
    } else {
      const amt = cents(amountCents, "Amount");
      if (amt < 50) throw bad("Amount must be at least 0.50.");
      item = { name: str(description, 120) || "Payment", qty: 1, unit_cents: amt, product_id: null };
    }
    const title = str(description, 120) || item.name;
    const settings = await getSettings(accountId);
    if (product && product.interval !== "one_time") {
      const link = await save("link", accountId, { name: `${title} - ${name}`, items: [item], tax_rate_id: settings.default_tax_rate_id || null, allow_coupons: false });
      await col("link").doc(link.id).set({ ...strip(link), contact_id: c.id, source: "text_to_pay" });
      return { ok: true, type: "link", id: link.id, url: publicUrl("link", link.public_token), amount_cents: link.total_cents, token: link.public_token };
    }
    const inv = await save("invoice", accountId, {
      customer_name: name, customer_email: String(contact.email || "").toLowerCase(), customer_phone: contact.phone || "", contact_id: c.id,
      title, items: [item], tax_rate_id: settings.default_tax_rate_id || null,
      issue_date: today(), due_date: addDays(today(), termsDays(settings)),
    });
    await col("invoice").doc(inv.id).set({ ...strip(inv), source: "text_to_pay", status: "sent", sent_at: iso(clock()) });
    let delivery = null;
    // already marked sent above, so this is a (first) delivery: "resend", not "send" (which never sends a sent invoice twice)
    if (send && (send.email || send.sms)) delivery = (await invoiceAction(accountId, inv.id, "resend", { channels: send })).delivery;
    return { ok: true, type: "invoice", id: inv.id, number: inv.number, url: publicUrl("invoice", inv.public_token), amount_cents: inv.total_cents, token: inv.public_token, delivery };
  }

  // ------------------------------------------------------------- PDF data ----
  async function documentForPdf(type, doc) {
    const settings = await getSettings(doc.account_id);
    return { type, doc, business: await businessFor(doc.account_id, settings), footer: settings.invoice_footer || "" };
  }
  async function pdfDataOwned(accountId, type, id) {
    if (!["invoice", "estimate"].includes(type)) throw bad("Only invoices and estimates have a PDF.");
    return documentForPdf(type, await getOwned(type, accountId, id));
  }
  async function pdfDataPublic(type, tokenValue) {
    if (!["invoice", "estimate"].includes(type)) throw bad("Only invoices and estimates have a PDF.");
    return documentForPdf(type, await findByToken(type, tokenValue));
  }

  async function tick(nowMs = clock()) {
    const out = { recurring: [], reminders: [], renewals: [], expired_estimates: 0, errors: [] };
    const step = async (name, fn) => { try { out[name] = await fn(); } catch (err) { out.errors.push(`${name}: ${err.message}`); } };
    await step("recurring", () => generateRecurring(nowMs));
    await step("reminders", () => sendReminders(nowMs));
    await step("renewals", () => renewSubscriptions(nowMs));
    await step("expired_estimates", () => expireEstimates(nowMs));
    return out;
  }

  return {
    list, save, remove, invoiceAction, estimateAction, recordManual, refund, cancelSubscription, resumeSubscription, stats,
    getPublic, publicPay, createCheckout, confirmCheckout, estimateRespond, handleStripeEvent, applyCheckoutSession,
    getSettings, saveSettings, settingsView, connection, stripeConnectUrl, agencyConnectUrl, stripeConnectCallback, stripeDisconnect, mockConnect,
    createPaymentLinkForContact, pdfDataOwned, pdfDataPublic, generateRecurring, sendReminders, renewSubscriptions, expireEstimates, tick,
  };
}

module.exports = { createPaymentsService, addInterval, nthPeriod, computeTotals, couponProblem, reminderDue, monthlyValue, documentEmail };
