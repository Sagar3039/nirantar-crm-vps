/**
 * Payments module (sub-account -> its own customers). Mirrors GoHighLevel's Payments app:
 * Transactions, Invoices (one-off + recurring, reminders, PDF), Estimates, Products, Payment Links,
 * Subscriptions (renewals, dunning, cancel at period end), Coupons, Tax rates, Text-to-pay.
 *
 * Two money modes per sub-account:
 *   "stripe" - the sub-account connected its own Stripe account through Stripe Connect (Standard, OAuth).
 *              Customers pay on Stripe-hosted Checkout; Stripe renews subscriptions; the Connect webhook
 *              (handleStripeEvent) marks things paid. Raw card data never reaches our servers.
 *   "test"   - no Stripe Connect on the server: the mock provider, which only accepts Stripe's published test card
 *              numbers and is labelled "Test mode" everywhere. Test mode is off whenever the server can connect a
 *              live Stripe account, and a live connection that was disconnected never falls back to it (B14).
 *              Test-mode payments (mode "test", or Stripe with livemode false) are left out of stats and reports,
 *              and in production they do not start workflows (billing/testMode.js).
 *
 * Invoices are settled against their total (B15): a payment for less marks the invoice "partially_paid" and flags it
 * for review (the customer can pay the balance), a payment in another currency is flagged, an overpayment is paid +
 * flagged. Editing or voiding an invoice expires its open Stripe Checkout Session. Issued invoices are voided, never
 * deleted, and numbers come from a transactional per-account counter with a uniqueness check (P5-1).
 *
 * GST (P6-2, P6-3; billing/gst.js): with Settings -> GST on, every invoice, estimate and payment link carries a `gst`
 * block (seller and buyer GSTIN / state, place of supply, per-line HSN/SAC, rate, taxable value, CGST + SGST or IGST)
 * and its totals come from it. A GST invoice gets its number only when it is issued (sent, marked sent, paid offline):
 * <prefix>/<FY>/<seq>, a separate gap-free series per financial year (April-March, IST), so deleting a draft never
 * leaves a gap. A paid payment link issues a paid tax invoice for the payment. Credit notes (PayCreditNote, own series)
 * are issued by hand, by refunds and by voiding a GST invoice; GSTR-1 CSVs come from gstr1Export. Accounts without GST
 * keep the flat tax rate and the INV-1001 numbering. Amounts are in the account's currency (Settings; INR by default
 * for an account in India), never assumed to be USD; documents keep the currency they were made in.
 *
 * Collections (client-locked, written only here):
 *   PayProduct, PayInvoice, PayLink, PayTransaction, PaySubscription, PayEstimate, PayCoupon, PayCreditNote,
 *   PaySettings/{accountId} (tax rates, GST profile, currency, reminders, numbering, Stripe connection; field by field),
 *   PayWebhookEvent/{eventId} (dedupe receipts; also Stripe events parked until their subscription exists),
 *   BillingConfig/payments_tick_state (the daily job's resume cursor)
 */
const crypto = require("node:crypto");
const core = require("./core");
const { BillingError } = require("./service");
const { isTestPayment } = require("./testMode");
const gst = require("./gst");
const appUrls = require("../lib/appUrls");
const auditContext = require("../audit/context");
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
  estimate: "PayEstimate", coupon: "PayCoupon", credit_note: "PayCreditNote",
};
/** Currencies an account can invoice in (Settings -> Payments). Existing documents keep theirs. */
const CURRENCIES = ["inr", "usd", "eur", "gbp", "aud", "cad", "sgd", "aed"];
/** Is this sub-account in India (country "IN" / "India", or an Indian time zone)? Then it invoices in INR by default. */
const inIndia = (sub) => /^(in|ind|india)$/i.test(String(sub?.country || "").trim()) || /^Asia\/(Kolkata|Calcutta)$/.test(String(sub?.timezone || ""));
const strip = ({ id, ...r }) => r;
const DAY = core.DAY;
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const INTERVALS = ["day", "week", "month", "year"];
/** The web app's public origin (APP_ORIGIN / APP_BASE_URL, else https://<project>.web.app; see lib/appUrls.js). */
const defaultAppUrl = () => appUrls.appOrigin();
const DEFAULT_TERMS_DAYS = 7;
const SEND_LOCK_MS = 2 * 60 * 1000; // an invoice send in progress blocks a second Send / Resend
const PAY_LOCK_MS = 2 * 60 * 1000; // a test-mode payment in progress blocks a second submit
const RENEW_LOCK_MS = 5 * 60 * 1000; // a test-mode renewal in progress (claimed by one tick) is skipped by another
const TICK_PAGE = 200; // documents per page in the daily job
const PARKED_EVENT_TTL_MS = 7 * DAY; // a Stripe event waiting for its subscription is dropped after a week
/** Invoice statuses that mean "money was taken": no edit, no delete, no void (refund instead). */
const SETTLED = ["paid", "partially_paid", "refunded", "partially_refunded"];
/**
 * What the customer owes for an invoice: its total, less credit notes issued to reduce it (not those that record a
 * refund), less what was paid in the invoice's currency.
 */
const invoiceOwed = (inv) => Math.max((Number(inv?.total_cents) || 0) - (Number(inv?.credited_open_cents) || 0), 0);
const invoiceDue = (inv) => Math.max(invoiceOwed(inv) - (Number(inv?.amount_paid_cents) || 0), 0);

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
/** Minor units in the document's currency ("₹1,23,456.00" with Indian grouping for INR, "$97.00", "€5.00"). */
const money = (cents, currency = "usd") => {
  const cur = String(currency || "usd").toUpperCase();
  try { return new Intl.NumberFormat(cur === "INR" ? "en-IN" : "en-US", { style: "currency", currency: cur }).format((cents || 0) / 100); } catch { return `${((cents || 0) / 100).toFixed(2)} ${cur}`; }
};

/** Tax rows of a document for emails and pages: CGST / SGST / IGST for GST documents, else the one flat tax. */
function taxRows(doc) {
  const t = doc.gst?.totals;
  if (!t) return doc.tax_cents ? [[doc.tax_name || "Tax", doc.tax_cents]] : [];
  const rows = [];
  if (t.cgst_minor) rows.push(["CGST", t.cgst_minor], ["SGST", t.sgst_minor]);
  if (t.igst_minor) rows.push(["IGST", t.igst_minor]);
  return rows;
}

/** Branded email for an invoice / estimate / reminder. Plain, table-based HTML that renders in every client. */
function documentEmail({ kind, business, doc, url, reminder = null }) {
  const label = kind === "estimate" ? "Estimate" : doc.gst ? gst.docTitle(doc.gst) : "Invoice";
  const cur = doc.currency || "usd";
  const gstLines = doc.gst?.lines || null;
  const rows = (doc.items || []).map((i, k) => {
    const code = gstLines?.[k]?.hsn_sac ? ` <span style="color:#888">(HSN/SAC ${esc(gstLines[k].hsn_sac)}${doc.gst.supply.tax !== "none" ? `, GST ${gstLines[k].gst_rate}%` : ""})</span>` : "";
    return `<tr><td style="padding:6px 0;color:#333">${esc(i.name)} &times; ${i.qty}${code}</td><td style="padding:6px 0;text-align:right;color:#333">${money(i.qty * i.unit_cents, cur)}</td></tr>`;
  }).join("");
  const taxes = taxRows(doc).map(([name, amount]) => `<tr><td style="padding:6px 0;color:#333">${esc(name)}</td><td style="padding:6px 0;text-align:right;color:#333">${money(amount, cur)}</td></tr>`).join("");
  const g = doc.gst;
  const gstInfo = g ? [
    g.seller?.gstin ? `GSTIN ${esc(g.seller.gstin)}` : "",
    g.buyer?.gstin ? `Your GSTIN ${esc(g.buyer.gstin)}` : "",
    g.supply?.place_of_supply?.code ? `Place of supply ${esc(gst.posLabel(g.supply.place_of_supply.code))}` : "",
  ].filter(Boolean).join(" &middot; ") : "";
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
${g ? `<tr><td style="padding:6px 0;color:#333">Taxable value</td><td style="padding:6px 0;text-align:right;color:#333">${money(g.totals.taxable_minor, cur)}</td></tr>` : ""}
${taxes}
<tr><td style="padding:10px 0;border-top:1px solid #eee;font-weight:bold;color:#111">Total</td><td style="padding:10px 0;border-top:1px solid #eee;text-align:right;font-weight:bold;color:#111">${money(doc.total_cents, cur)}</td></tr></table></td></tr>
${gstInfo ? `<tr><td style="padding-top:8px;font-size:12px;color:#666">${gstInfo}</td></tr>` : ""}
${g ? `<tr><td style="padding-top:4px;font-size:12px;color:#666">${esc(gst.amountInWords(doc.total_cents, cur))}</td></tr>` : ""}
<tr><td style="padding-top:20px"><a href="${esc(url)}" style="display:inline-block;background:#2563eb;color:#ffffff;text-decoration:none;font-size:14px;font-weight:bold;padding:11px 20px;border-radius:8px">${cta}</a></td></tr>
${doc.notes ? `<tr><td style="padding-top:18px;font-size:12px;color:#666;white-space:pre-wrap">${esc(doc.notes)}</td></tr>` : ""}
<tr><td style="padding-top:22px;font-size:11px;color:#999">Questions? Reply to this email${business.phone ? ` or call ${esc(business.phone)}` : ""}.</td></tr>
</table></td></tr></table></body></html>`;
  const subject = reminder != null
    ? (reminder > 0 ? `Overdue: invoice ${doc.number} from ${business.name}` : `Reminder: invoice ${doc.number} from ${business.name}`)
    : `${label} ${doc.number} from ${business.name}`;
  const taxText = g ? `\n${taxRows(doc).map(([n, a]) => `${n}: ${money(a, cur)}`).join("\n")}${g.seller?.gstin ? `\nGSTIN: ${g.seller.gstin}` : ""}` : "";
  const text = `${lead.replace(/<[^>]+>/g, "")}\n\n${label} ${doc.number || ""}: ${money(doc.total_cents, cur)}${due ? ` (${due})` : ""}${taxText}\n${cta}: ${url}\n`;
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
 *   appUrl () => base URL of the web app used in links we send,
 *   wallClock () => real time in ms, for the daily job's time budget (tests move it; `clock` is the business date).
 */
function createPaymentsService({ db, provider, billing, clock = () => Date.now(), stripe = null, notify = null, appUrl = defaultAppUrl, automation = automationEvents, memberships = membershipsHook, wallClock = () => Date.now(),
  estimateAnswered = null }) {
  const col = (t) => db.collection(COLL[t] || t);
  /** Who the audit log names for an invoice write: the payments callable's caller (audit/context.js), else {} = System. */
  const auditStamp = () => auditContext.currentStamp();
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
    credit_note_prefix: "CN", next_credit_note_number: 1001,
    // GST invoicing (Settings -> GST): null / { enabled: false } = off; on: { enabled: true, ...gst.cleanSellerProfile() }
    gst: null,
  };

  async function getSettings(accountId) {
    const snap = await db.collection("PaySettings").doc(accountId).get();
    const d = snap.exists ? snap.data() : {};
    // Currency: as chosen in Settings; until then INR for an account in India, else USD (what every older document has).
    let currency = CURRENCIES.includes(String(d.currency || "").toLowerCase()) ? String(d.currency).toLowerCase() : null;
    if (!currency) {
      const sa = await db.collection("SubAccount").doc(accountId).get().catch(() => null);
      currency = sa?.exists && inIndia(sa.data()) ? "inr" : "usd";
    }
    return {
      ...DEFAULT_SETTINGS, ...d, currency,
      reminders: { ...DEFAULT_SETTINGS.reminders, ...(d.reminders || {}), channels: { ...DEFAULT_SETTINGS.reminders.channels, ...(d.reminders?.channels || {}) } },
      subscriptions: { ...DEFAULT_SETTINGS.subscriptions, ...(d.subscriptions || {}) },
      business: { ...DEFAULT_SETTINGS.business, ...(d.business || {}) },
      tax_rates: Array.isArray(d.tax_rates) ? d.tax_rates : [],
    };
  }

  // ------------------------------------------------------------------ GST ----
  /** The account's GST seller profile when GST invoicing is on, else null (flat tax rates, as before). */
  const gstSeller = (settings) => (settings?.gst?.enabled && gst.isGstSeller(settings.gst) ? settings.gst : null);

  /** Line items for a GST document: each keeps its HSN/SAC and rate (from the line, else the product, else the profile). */
  async function gstItems(accountId, items, seller, raw = []) {
    const products = new Map();
    for (const i of items) {
      if (i.product_id && !products.has(i.product_id)) {
        const p = await col("product").doc(i.product_id).get().catch(() => null);
        products.set(i.product_id, p?.exists && p.data().account_id === accountId ? p.data() : null);
      }
    }
    return items.map((i, k) => {
      const r = raw[k] || {};
      const prod = i.product_id ? products.get(i.product_id) : null;
      const hsn = r.hsn_sac !== undefined && r.hsn_sac !== null && r.hsn_sac !== "" ? r.hsn_sac : prod?.hsn_sac || seller.default_sac || "";
      const rate = r.gst_rate !== undefined && r.gst_rate !== null && r.gst_rate !== "" ? r.gst_rate : prod?.gst_rate ?? seller.default_gst_rate;
      try {
        return { ...i, hsn_sac: gst.cleanHsnSac(hsn), gst_rate: gst.cleanRate(rate, seller.default_gst_rate) };
      } catch (err) {
        throw bad(`Item "${i.name}": ${err.message}`);
      }
    });
  }

  /** The buyer of an invoice / estimate from the form (customer GSTIN, state, country, address). */
  function gstBuyer(input, name) {
    try {
      return gst.cleanBuyer({ name, gstin: input.customer_gstin, state_code: input.customer_state_code, country: input.customer_country, address: input.customer_address });
    } catch (err) {
      throw bad(err.message);
    }
  }

  /**
   * Totals of a GST document: subtotal, manual % discount and coupon as before, then GST per line on what is left.
   * Returns the document fields ({ subtotal_cents, discount_cents, coupon_discount_cents, tax_cents, total_cents, gst }).
   */
  function gstTotals(items, { seller, buyer, discountPercent = 0, coupon = null, stored = null }) {
    const base = computeTotals(items, { discountPercent, coupon, taxPercent: 0 });
    const g = stored
      ? gst.recompute(stored, { discountMinor: base.discount_cents, buyer })
      : gst.buildGst({ seller, buyer, lines: items.map((i) => ({ name: i.name, hsn_sac: i.hsn_sac, qty: i.qty, unit_minor: i.unit_cents, gst_rate: i.gst_rate })), discountMinor: base.discount_cents });
    return {
      subtotal_cents: base.subtotal_cents, discount_cents: base.discount_cents, coupon_discount_cents: base.coupon_discount_cents,
      tax_cents: g.totals.tax_minor, total_cents: g.totals.total_minor, gst: g, tax_rate_id: null, tax_name: "GST", tax_percent: null,
    };
  }

  /** Totals of any document (GST or flat tax) after a coupon / discount change. */
  const docTotals = (doc, { coupon = null, discountPercent = doc.discount_percent || 0 } = {}) => (doc.gst
    ? gstTotals(doc.items, { discountPercent, coupon, stored: doc.gst })
    : computeTotals(doc.items, { discountPercent, coupon, taxPercent: doc.tax_percent || 0 }));

  /** What one item of a document costs including its tax (Stripe line items, subscription prices). */
  const itemGross = (doc, k) => {
    const item = doc.items[k];
    if (doc.gst?.lines?.[k]) return doc.gst.lines[k].total_minor;
    return Math.round(item.unit_cents * item.qty * (1 + (doc.tax_percent || 0) / 100));
  };

  const settingsRef = (accountId) => db.collection("PaySettings").doc(accountId);

  /**
   * Field-level, transactional settings write (P5-1): only the top-level fields in `patch` change (each replaced
   * whole), so a stale copy can never roll back the invoice / estimate counter (reserveNumber) or a Stripe update that
   * landed meanwhile. Returns the document as written.
   */
  async function writeSettings(accountId, patch) {
    const ref = settingsRef(accountId);
    const now = iso(clock());
    return db.runTransaction(async (tx) => {
      const snap = await tx.get(ref);
      const fields = { ...patch, account_id: accountId, updated_at: now };
      if (snap.exists) tx.update(ref, fields);
      else tx.set(ref, { created_at: now, ...fields });
      return { ...(snap.exists ? snap.data() : { created_at: now }), ...fields };
    });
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
    if (input.credit_note_prefix !== undefined) patch.credit_note_prefix = str(input.credit_note_prefix, 8).toUpperCase().replace(/[^A-Z0-9-]/g, "") || "CN";
    if (input.currency !== undefined) {
      const c = String(input.currency || "").toLowerCase();
      if (!CURRENCIES.includes(c)) throw bad(`Pick one of ${CURRENCIES.map((x) => x.toUpperCase()).join(", ")}.`);
      patch.currency = c;
    }
    if (input.gst !== undefined) {
      const g = input.gst || {};
      if (!g.enabled) patch.gst = { ...(cur.gst || {}), enabled: false };
      else {
        try {
          const profile = gst.cleanSellerProfile({ ...g, invoice_prefix: undefined, credit_note_prefix: undefined, default_sac: g.default_sac ?? "" });
          // GST numbers use the invoice / credit note prefixes of this page: <prefix>/<FY>/<seq> must fit 16 characters.
          gst.cleanPrefix(patch.invoice_prefix ?? cur.invoice_prefix, "INV");
          gst.cleanPrefix(patch.credit_note_prefix ?? cur.credit_note_prefix, "CN");
          const { invoice_prefix: _ip, credit_note_prefix: _cp, ...rest } = profile;
          patch.gst = { enabled: true, ...rest, enabled_at: cur.gst?.enabled ? cur.gst.enabled_at || iso(clock()) : iso(clock()) };
        } catch (err) {
          throw bad(err.message);
        }
      }
    } else if (gstSeller(cur) && (patch.invoice_prefix || patch.credit_note_prefix)) {
      try {
        gst.cleanPrefix(patch.invoice_prefix ?? cur.invoice_prefix, "INV");
        gst.cleanPrefix(patch.credit_note_prefix ?? cur.credit_note_prefix, "CN");
      } catch (err) {
        throw bad(err.message);
      }
    }
    if ((patch.invoice_prefix ?? cur.invoice_prefix) === (patch.credit_note_prefix ?? cur.credit_note_prefix)) throw bad("Invoices and credit notes need different number prefixes.");
    if (input.payment_terms_days !== undefined) {
      const d = Math.round(Number(input.payment_terms_days));
      if (!(d >= 0 && d <= 365)) throw bad("Payment terms must be 0 to 365 days.");
      patch.payment_terms_days = d;
    }
    if (input.invoice_footer !== undefined) patch.invoice_footer = str(input.invoice_footer, 500);
    const next = await writeSettings(accountId, patch);
    return { ok: true, settings: settingsView(await getSettings(accountId).then((s) => ({ ...s, ...next }))) };
  }

  /**
   * Per-account counter -> "INV-1001", for use INSIDE a transaction (its reads; call `commit()` with the other writes).
   * A number already used by a document of the account (a counter rolled back before P5-1, a prefix switched back)
   * is skipped, so numbers stay unique per account. Only the counter field is written.
   */
  async function reserveNumber(tx, accountId, kind, { gstDate = null } = {}) {
    const ref = settingsRef(accountId);
    const snap = await tx.get(ref);
    const d = snap.exists ? snap.data() : {};
    const defaults = { estimate: ["estimate_prefix", "EST"], invoice: ["invoice_prefix", "INV"], credit_note: ["credit_note_prefix", "CN"] }[kind];
    const prefix = d[defaults[0]] || defaults[1];
    let field;
    let format;
    let n;
    if (gstDate) {
      // GST (Rule 46(b)): one consecutive series per financial year, <prefix>/<26-27>/<0001>, at most 16 characters.
      const fy = gst.financialYear(gstDate);
      field = `gst_seq_${kind}_${fy.start}`;
      n = Math.max(Math.round(Number(d[field])) || 1, 1);
      format = (x) => gst.formatDocNumber(prefix, fy.short, x);
    } else {
      field = `next_${kind}_number`;
      n = Math.max(Math.round(Number(d[field])) || 1001, 1);
      format = (x) => `${prefix}-${x}`;
    }
    let number;
    try {
      for (let tries = 0; tries < 25; tries++, n++) {
        number = format(n);
        const used = await tx.get(col(kind).where("account_id", "==", accountId).where("number", "==", number).limit(1));
        if (used.empty) break;
      }
    } catch (err) {
      if (err instanceof gst.GstError) throw pre(err.message);
      throw err;
    }
    return {
      number,
      commit: () => (snap.exists ? tx.update(ref, { [field]: n + 1 }) : tx.set(ref, { account_id: accountId, created_at: iso(clock()), [field]: n + 1 })),
    };
  }

  /**
   * Issues a GST invoice that has no number yet (a draft), inside `tx` (call before its writes): the number of the
   * financial year it is issued in, and the issue date (IST). The payment window of the draft is kept. Returns null for
   * an invoice that already has its number (every non-GST invoice: they are numbered when created).
   */
  async function issueNumber(tx, accountId, cur) {
    if (cur.number || !cur.gst) return null;
    const day = gst.istDate(clock());
    const num = await reserveNumber(tx, accountId, "invoice", { gstDate: day });
    const windowDays = cur.issue_date && cur.due_date ? Math.max(Math.round((Date.parse(`${cur.due_date}T00:00:00Z`) - Date.parse(`${cur.issue_date}T00:00:00Z`)) / DAY), 0) : 0;
    const due = cur.due_date && cur.due_date >= day ? cur.due_date : addDays(day, windowDays);
    return { fields: { number: num.number, issue_date: day, due_date: due, issued_at: iso(clock()) }, commit: num.commit };
  }

  /** Creates a numbered invoice / estimate and takes its number in ONE transaction: no gap, no duplicate. */
  async function createNumbered(kind, accountId, row, ref = col(kind).doc()) {
    return db.runTransaction(async (tx) => {
      const r = await reserveNumber(tx, accountId, kind);
      const doc = { ...row, number: r.number };
      tx.set(ref, doc);
      r.commit();
      return { id: ref.id, ...doc };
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

  /** The simulated test-mode connection (mock), kept on the sub-account's BillingAccount. */
  async function mockConnection(accountId) {
    const owner = billing?.getAccount ? await billing.getAccount(billing.subKey(accountId)) : null;
    return owner?.stripe_connect?.connected ? owner.stripe_connect : null;
  }

  /**
   * { mode: "stripe"|"test", connected, account_id, ... } for one sub-account.
   * Test mode (B14) is only reachable when the server cannot connect a live Stripe account, and never as a silent
   * fallback: after a live connection is disconnected, test mode counts only if it was switched on again afterwards.
   */
  async function connection(accountId, settings = null) {
    const s = settings || await getSettings(accountId);
    if (s.stripe?.connected && s.stripe.account_id) {
      return { mode: "stripe", connected: true, account_id: s.stripe.account_id, livemode: Boolean(s.stripe.livemode), charges_enabled: s.stripe.charges_enabled !== false, payouts_enabled: Boolean(s.stripe.payouts_enabled), business_name: s.stripe.business_name || "", connected_at: s.stripe.connected_at || null, server_ready: stripeReady() };
    }
    if (!stripe?.connectReady) {
      const mock = await mockConnection(accountId);
      const liveEnded = s.stripe?.disconnected_at || null;
      if (mock && (!liveEnded || String(mock.connected_at || "") >= String(liveEnded))) return { mode: "test", ...mock, connected: true, server_ready: stripeReady() };
    }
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
    const settings = ["invoice", "link", "estimate", "product"].includes(type) ? await getSettings(accountId) : null;
    const seller = settings ? gstSeller(settings) : null;
    if (type === "product") {
      const name = str(input.name, 120);
      if (!name) throw bad("Product name is required.");
      const interval = input.interval && input.interval !== "one_time" ? input.interval : "one_time";
      if (!["one_time", ...INTERVALS].includes(interval)) throw bad("Invalid billing interval.");
      const count = interval === "one_time" ? 1 : Math.round(Number(input.interval_count || 1));
      if (!(count >= 1 && count <= 52)) throw bad("Bill every 1 to 52 periods.");
      const trial = interval === "one_time" ? 0 : Math.round(Number(input.trial_days || 0));
      if (!(trial >= 0 && trial <= 365)) throw bad("Trial must be 0 to 365 days.");
      // A product keeps its currency once it has one (an older USD product stays USD); new ones take the account's.
      const prev = id ? await getOwned("product", accountId, id) : null;
      let hsn = "";
      let rate = null;
      try {
        hsn = gst.cleanHsnSac(input.hsn_sac);
        rate = input.gst_rate === undefined || input.gst_rate === null || input.gst_rate === "" ? null : gst.cleanRate(input.gst_rate);
      } catch (err) {
        throw bad(err.message);
      }
      doc = {
        name, description: str(input.description, 500), price_cents: cents(input.price_cents, "Price"), interval, interval_count: count, trial_days: trial,
        currency: prev?.currency || settings.currency, is_active: input.is_active !== false, hsn_sac: hsn, gst_rate: rate,
      };
    } else if (type === "invoice" || type === "estimate") {
      let items = cleanItems(input.items);
      const discount = Number(input.discount_percent || 0);
      if (!(discount >= 0 && discount <= 100)) throw bad("Discount and tax must be between 0 and 100%.");
      const contact = cleanContact(input);
      if (!contact.customer_name) throw bad("Customer name is required.");
      const coupon = input.coupon_code ? await usableCoupon(accountId, input.coupon_code) : null;
      // An edited document keeps the currency it was made in.
      const prev = id ? await getOwned(type, accountId, id) : null;
      let totals;
      let buyerFields = { customer_address: str(input.customer_address, 300) };
      if (seller) {
        items = await gstItems(accountId, items, seller, input.items);
        const buyer = gstBuyer(input, contact.customer_name);
        buyerFields = { customer_gstin: buyer.gstin, customer_state_code: buyer.state_code, customer_country: buyer.country, customer_address: buyer.address };
        totals = gstTotals(items, { seller: { ...seller, name: settings.business.name, email: settings.business.email, phone: settings.business.phone }, buyer, discountPercent: discount, coupon });
      } else {
        const tax = resolveTax(settings, input);
        totals = { ...tax, ...computeTotals(items, { discountPercent: discount, coupon, taxPercent: tax.tax_percent }), gst: null };
      }
      doc = {
        ...contact, ...buyerFields, title: str(input.title, 120) || (type === "estimate" ? "Estimate" : "Invoice"), items, discount_percent: discount,
        coupon_code: coupon ? coupon.code : null, coupon_id: coupon ? coupon.id : null,
        ...totals,
        notes: str(input.notes, 1000), currency: prev?.currency || settings.currency,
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
      let items = cleanItems(input.items);
      const prev = id ? await getOwned("link", accountId, id) : null;
      let totals;
      if (seller) {
        items = await gstItems(accountId, items, seller, input.items);
        // The payer is not known yet: priced as a sale to a consumer in the seller's state (place of supply = supplier's
        // location when the recipient's address is not on record). The tax invoice issued on payment uses the same.
        const buyer = { name: "", gstin: "", state_code: seller.state_code, country: "IN", address: "" };
        totals = gstTotals(items, { seller: { ...seller, name: settings.business.name, email: settings.business.email, phone: settings.business.phone }, buyer });
      } else {
        const tax = resolveTax(settings, input);
        totals = { ...tax, ...computeTotals(items, { taxPercent: tax.tax_percent }), gst: null };
      }
      doc = {
        name: str(input.name, 120) || "Payment link", description: str(input.description, 500), items, ...totals, allow_coupons: input.allow_coupons !== false,
        collect_phone: Boolean(input.collect_phone), is_active: input.is_active !== false, currency: prev?.currency || settings.currency,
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
      const notEditable = (cur) => {
        if (type === "invoice" && ["void", ...SETTLED].includes(cur.status)) return pre("A paid, partially paid or void invoice cannot be edited.");
        // A tax invoice that was issued is a filed document: it is corrected with a credit note, never rewritten.
        if (type === "invoice" && cur.gst && cur.number) return pre("This tax invoice has been issued, so it cannot be changed. Issue a credit note for it and create a new invoice instead.");
        if (type === "estimate" && ["accepted", "invoiced", "void"].includes(cur.status)) return pre("An accepted, invoiced or void estimate cannot be edited.");
        return null;
      };
      const before = await getOwned(type, accountId, id);
      const why = notEditable(before);
      if (why) throw why;
      // B15: the customer may have a Stripe Checkout Session open for the old amount. Expire it first (if it was paid
      // meanwhile, that payment is applied and the edit refused), and forget it in the same write as the edit.
      if (type === "invoice" && before.checkout_session_id) await closeCheckoutSession(accountId, before.checkout_session_id);
      // Only the edited fields are written, after re-reading the document: a payment, a send or a coupon use that
      // lands meanwhile is never overwritten by a stale copy.
      const ref = col(type).doc(id);
      const saved = await db.runTransaction(async (tx) => {
        const snap = await tx.get(ref);
        if (!snap.exists || snap.data().account_id !== accountId) throw bad("Not found.");
        const cur = snap.data();
        const stop = notEditable(cur);
        if (stop) throw stop;
        const patch = { ...doc, updated_at: now };
        if (type === "invoice" && cur.recurring && doc.recurring) {
          // keep the schedule's progress when only the content changes
          patch.recurring_cycles = cur.recurring_cycles || 0;
          patch.recurring_next_at = cur.recurring_cycles ? cur.recurring_next_at : doc.recurring_next_at;
        }
        if (type === "invoice") Object.assign(patch, { checkout_session_id: null, checkout_session_expires_at: null, ...auditStamp() });
        tx.update(ref, patch);
        return { lateSession: type === "invoice" && cur.checkout_session_id && cur.checkout_session_id !== before.checkout_session_id ? cur.checkout_session_id : null, row: { id, ...cur, ...patch } };
      });
      // A session opened between the first read and the write was for the old amount too.
      if (saved.lateSession) await closeCheckoutSession(accountId, saved.lateSession).catch((err) => console.warn("[payments] stale checkout session not expired:", err.message));
      return saved.row;
    }
    const row = { ...doc, account_id: accountId, created_at: now };
    if (type === "invoice") Object.assign(row, { status: doc.recurring ? "recurring" : "draft", public_token: token(), reminders_sent: [], ...auditStamp() });
    if (type === "estimate") Object.assign(row, { status: "draft", public_token: token() });
    if (type === "link") row.public_token = token();
    if (type === "coupon") row.uses = 0;
    // Invoices and estimates take their number in the same transaction that creates them (no gap, no duplicate). A GST
    // invoice is numbered when it is issued (issueNumber), so a draft that is deleted leaves no gap in the series.
    if (type === "invoice" && doc.gst && !doc.recurring) {
      row.number = null;
      const ref = await col(type).add(row);
      return { id: ref.id, ...row };
    }
    if (type === "estimate" || (type === "invoice" && !doc.recurring)) return createNumbered(type, accountId, row);
    if (type === "invoice") row.number = "RECURRING";
    const ref = await col(type).add(row);
    return { id: ref.id, ...row };
  }

  async function remove(type, accountId, id) {
    if (!["product", "invoice", "link", "estimate", "coupon"].includes(type)) throw bad(type === "credit_note" ? "Credit notes are part of your tax records and cannot be deleted." : "This resource cannot be deleted.");
    const cur = await getOwned(type, accountId, id);
    if (type === "invoice") {
      if (SETTLED.includes(cur.status)) throw pre("Paid invoices cannot be deleted. Refund the payment instead.");
      // P5-1: an invoice that was issued (sent at least once, or past draft) keeps its number: it is voided, not
      // deleted. Only a draft that never left the building, or a recurring schedule, is deleted.
      const issued = cur.status !== "recurring" && (cur.status !== "draft" || Boolean(cur.sent_at));
      if (issued) {
        if (cur.status !== "void") await invoiceAction(accountId, id, "void");
        return { ok: true, voided: true };
      }
    }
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
    const ref = col("invoice").doc(id);
    if (action === "send" || action === "resend") {
      const channels = payload.channels || { email: true, sms: false };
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
        if (action === "send" && ["sent", "partially_paid"].includes(cur.status)) return { already: true, cur };
        // A GST draft is issued now: it takes the next number of the financial year in this same transaction.
        const issued = await issueNumber(tx, accountId, cur);
        // A partly paid invoice stays partly paid when it is sent again (for the balance).
        const patch = { ...(issued?.fields || {}), status: cur.status === "partially_paid" ? "partially_paid" : "sent", sent_at: cur.sent_at || now, last_sent_at: now, send_lock_until: iso(clock() + SEND_LOCK_MS), ...auditStamp() };
        tx.update(ref, patch);
        issued?.commit();
        return { cur: { ...cur, ...patch } };
      });
      const url = publicUrl("invoice", claim.cur.public_token);
      if (claim.already) return { ok: true, already_sent: true, url, number: claim.cur.number, delivery: { url } };
      let delivery = null;
      try {
        delivery = (channels.email || channels.sms) ? await deliver(accountId, { kind: "invoice", doc: claim.cur, channels }) : { url };
      } finally {
        // Only the delivery result and the lock are written: status / payment fields may have changed meanwhile.
        await ref.update({ send_lock_until: null, ...(delivery ? { last_delivery: { email: delivery.email || null, sms: delivery.sms || null, at: now } } : {}) });
      }
      return { ok: true, url: delivery.url, number: claim.cur.number, delivery };
    }
    if (action === "credit_note") {
      // P5-1: a credit note against an issued invoice, for part of it (`amount_cents`, tax included) or all that is left.
      const amt = payload.amount_cents === undefined || payload.amount_cents === null || payload.amount_cents === "" ? null : cents(payload.amount_cents, "Credit amount");
      if (amt !== null && amt <= 0) throw bad("Enter an amount above zero, or leave it empty to credit everything that is left.");
      const out = await issueCreditNote(accountId, id, { amountCents: amt, reason: str(payload.reason, 200) || "Credit note", source: "manual" });
      return { ok: true, credit_note: out.credit_note };
    }
    /** Re-reads the invoice in a transaction, checks it, writes only `patch(cur)`'s fields. */
    const updateInvoice = (check, patch) => db.runTransaction(async (tx) => {
      const snap = await tx.get(ref);
      const cur = snap.exists ? snap.data() : null;
      if (!cur || cur.account_id !== accountId) throw bad("Invoice not found.");
      check(cur);
      const p = { ...patch(cur), ...auditStamp() };
      tx.update(ref, p);
      return { ...cur, ...p };
    });
    if (action === "void") {
      const refuse = (cur) => { if (["paid", "partially_paid", "partially_refunded"].includes(cur.status)) throw pre("Refund the payment instead of voiding this invoice."); };
      refuse(inv);
      if (inv.status === "void") return { ok: true };
      // Its Stripe Checkout Session must not stay payable (B15); a payment that completed meanwhile is applied instead.
      if (inv.checkout_session_id) await closeCheckoutSession(accountId, inv.checkout_session_id);
      const voided = await updateInvoice(refuse, () => ({ status: "void", voided_at: now, recurring_active: false, checkout_session_id: null, checkout_session_expires_at: null }));
      // An issued tax invoice cannot just disappear from the books: voiding it issues a credit note for what is left.
      let creditNote = null;
      if (voided.gst && voided.number && (Number(voided.total_cents) || 0) > (Number(voided.credited_cents) || 0)) {
        creditNote = (await issueCreditNote(accountId, id, { reason: "Invoice cancelled", source: "void", id: `cn_void_${id}` })).credit_note || null;
      }
      return { ok: true, ...(creditNote ? { credit_note: creditNote } : {}) };
    }
    if (action === "stop_recurring" || action === "resume_recurring") {
      if (!inv.recurring) throw pre("This invoice does not repeat.");
      await updateInvoice(() => {}, () => ({ recurring_active: action === "resume_recurring" }));
      return { ok: true };
    }
    if (action === "record_payment") {
      // Paid offline: what is still owed is recorded, in the same transaction that marks the invoice paid, so a double
      // click (or a card payment landing at the same moment) can never book it twice.
      const method = ["cash", "cheque", "bank_transfer", "other"].includes(payload.method) ? payload.method : "other";
      const txRef = col("transaction").doc();
      const r = await db.runTransaction(async (tx) => {
        const snap = await tx.get(ref);
        const cur = snap.exists ? snap.data() : null;
        if (!cur || cur.account_id !== accountId) throw bad("Invoice not found.");
        if (cur.status === "paid") throw pre("Invoice is already paid.");
        if (["void", "recurring", "refunded", "partially_refunded"].includes(cur.status)) throw pre("This invoice cannot take a payment.");
        const due = invoiceDue(cur);
        const paidIds = paymentIds(cur);
        // A GST draft paid offline is issued now (the payment is its time of supply).
        const issued = await issueNumber(tx, accountId, cur);
        const number = issued?.fields.number || cur.number;
        tx.set(txRef, {
          account_id: accountId, source: "invoice", source_id: id, description: `${number} - ${cur.customer_name}`, customer_name: cur.customer_name, customer_email: cur.customer_email || "",
          contact_id: cur.contact_id || null, amount_cents: due, currency: cur.currency || "usd", status: "succeeded", method, mode: "manual", created_at: now,
        });
        tx.update(ref, {
          ...(issued?.fields || {}),
          status: "paid", paid_at: now, paid_via: method, amount_paid_cents: (Number(cur.amount_paid_cents) || 0) + due, amount_due_cents: 0,
          payment_transaction_ids: [...paidIds, txRef.id], transaction_id: cur.transaction_id || txRef.id, needs_review: false, review_reason: null, paid_test_mode: false,
          ...auditStamp(),
        });
        issued?.commit();
        return { first: paidIds.length === 0, couponId: cur.coupon_id || null };
      });
      if (r.first && r.couponId) await redeemCoupon(r.couponId);
      return { ok: true, transaction_id: txRef.id };
    }
    throw bad("Unknown action.");
  }

  const paymentIds = (inv) => (Array.isArray(inv.payment_transaction_ids) ? inv.payment_transaction_ids : inv.transaction_id ? [inv.transaction_id] : []);

  /**
   * B15: books one payment against an invoice, in one transaction, comparing it with what is still owed.
   *   same currency, covers the balance  -> "paid" (more than owed: paid, flagged "overpaid" for review)
   *   same currency, less than owed      -> "partially_paid", flagged "underpaid"; the customer can pay the balance
   *   another currency                   -> nothing counted, flagged "currency_mismatch"; no more online payments
   * An invoice already paid, refunded or void keeps its state and the payment is flagged for a refund.
   * Idempotent per transaction id. Returns { status, first } | { duplicate_payment } | { already } | { missing }.
   */
  async function settleInvoice(invoiceId, { txId, amount, currency = null, method, contactId = null, testMode = false }) {
    const ref = col("invoice").doc(invoiceId);
    const txRef = col("transaction").doc(txId);
    const now = iso(clock());
    return db.runTransaction(async (t) => {
      const snap = await t.get(ref);
      if (!snap.exists) return { missing: true };
      const cur = snap.data();
      const paidIds = paymentIds(cur);
      if (paidIds.includes(txId)) return { already: true, status: cur.status };
      if (["paid", "refunded", "partially_refunded", "void"].includes(cur.status)) {
        // Paid twice (two Checkout tabs) or after a void: the invoice keeps its first payment; this one is refunded.
        t.update(txRef, { duplicate_payment: true, needs_refund: true, duplicate_of: cur.transaction_id || null, review_reason: cur.status === "void" ? "paid_after_void" : "duplicate_payment" });
        return { duplicate_payment: true, status: cur.status };
      }
      const invCurrency = String(cur.currency || "usd").toLowerCase();
      const payCurrency = String(currency || invCurrency).toLowerCase();
      const total = invoiceOwed(cur); // less credit notes that reduced it
      const before = Number(cur.amount_paid_cents) || 0;
      const patch = { payment_transaction_ids: [...paidIds, txId], last_payment_at: now };
      if (!cur.transaction_id) patch.transaction_id = txId;
      if (contactId && !cur.contact_id) patch.contact_id = contactId;
      if (payCurrency !== invCurrency) {
        // On hold until someone looks: no reminders asking the customer to pay again meanwhile.
        Object.assign(patch, { needs_review: true, review_reason: "currency_mismatch", reminders_paused: true, unmatched_payment: { transaction_id: txId, amount_cents: amount, currency: payCurrency } });
        t.update(txRef, { needs_review: true, review_reason: "currency_mismatch" });
      } else {
        const paid = before + (Number(amount) || 0);
        Object.assign(patch, { amount_paid_cents: paid, amount_due_cents: Math.max(total - paid, 0) });
        if (paid >= total) {
          Object.assign(patch, { status: "paid", paid_at: now, paid_via: method, paid_test_mode: Boolean(testMode), needs_review: paid > total, review_reason: paid > total ? "overpaid" : null, overpaid_cents: Math.max(paid - total, 0) });
        } else {
          Object.assign(patch, { status: "partially_paid", needs_review: true, review_reason: "underpaid" });
        }
      }
      t.update(ref, { ...patch, ...auditStamp() });
      return { status: patch.status || cur.status, first: paidIds.length === 0 };
    });
  }

  /**
   * Expires an invoice's Stripe Checkout Session so it cannot be paid any more (B15: the invoice was edited or
   * voided). If the customer completed it meanwhile, that payment is applied and the change refused. Without Stripe on
   * the server or a connection there is nothing to expire: the caller forgets the session and recordPaid's amount
   * check still catches a late payment.
   */
  async function closeCheckoutSession(accountId, sessionId) {
    if (!sessionId || !stripeReady()) return { closed: false };
    const conn = await connection(accountId);
    if (conn.mode !== "stripe" || !conn.account_id) return { closed: false };
    let session = null;
    try {
      session = stripe.expireCheckoutSession ? await stripe.expireCheckoutSession(conn.account_id, sessionId) : null;
    } catch (err) {
      // Already expired / completed (Stripe refuses to expire those), or a network error: look at it.
      session = stripe.retrieveCheckoutSession ? await stripe.retrieveCheckoutSession(conn.account_id, sessionId).catch(() => null) : null;
      if (!session) console.warn(`[payments] checkout session ${sessionId} could not be expired:`, err.message);
    }
    if (session && (session.status === "complete" || session.payment_status === "paid")) {
      await applyCheckoutSession(session, conn.account_id).catch((e) => console.warn("[payments] completed checkout not applied:", e.message));
      throw pre("The customer has just paid this invoice through Stripe Checkout, so it can no longer be changed. Refresh to see the payment.");
    }
    return { closed: Boolean(session && session.status === "expired") };
  }

  // ------------------------------------------------------ daily job paging ----
  /**
   * B7: walks every document of `query` in document-id order, `pageSize` at a time, from just after `after`, until it
   * runs out or the wall clock passes `deadline`. Returns { complete, cursor } (cursor: the last id handled, to resume
   * from). At least one document is handled per call, so a run always makes progress. A document that throws is
   * logged in `errors` and skipped, so one bad document never blocks the rest.
   */
  async function pageThrough(query, { after = null, deadline = Infinity, pageSize = TICK_PAGE, errors = [] } = {}, onDoc) {
    let cursor = after || null;
    let handled = 0;
    const late = () => handled > 0 && wallClock() > deadline;
    for (;;) {
      if (late()) return { complete: false, cursor };
      let q = query.orderBy("__name__").limit(pageSize);
      if (cursor) q = q.startAfter(cursor);
      const snap = await q.get();
      for (const d of snap.docs) {
        if (late()) return { complete: false, cursor };
        try { await onDoc(d); } catch (err) { errors.push(`${d.id}: ${err.message}`); }
        cursor = d.id;
        handled++;
      }
      if (snap.docs.length < pageSize) return { complete: true, cursor: null };
    }
  }

  /**
   * One cycle of a recurring template, claimed in a transaction: the child invoice has a deterministic id
   * (<template>_c<cycle>), takes its number, and the template moves to the next date, all in one commit. A retried or
   * overlapping run finds the template no longer due and generates nothing. Sent after the commit ("send" is a no-op
   * for an invoice that is already sent).
   */
  async function generateOne(templateId, nowMs) {
    const tplRef = col("invoice").doc(templateId);
    const made = await db.runTransaction(async (tx) => {
      const snap = await tx.get(tplRef);
      if (!snap.exists) return null;
      const tpl = { id: templateId, ...snap.data() };
      if (!tpl.recurring_active || !tpl.recurring || tpl.status !== "recurring" || !tpl.recurring_next_at || Date.parse(tpl.recurring_next_at) > nowMs) return null;
      const r = tpl.recurring;
      const cycles = (tpl.recurring_cycles || 0) + 1;
      const childRef = col("invoice").doc(`${templateId}_c${cycles}`);
      const existing = await tx.get(childRef);
      // A GST child is numbered when it is sent (just below), like any GST invoice.
      const num = existing.exists ? null : tpl.gst ? { number: null, commit: () => {} } : await reserveNumber(tx, tpl.account_id, "invoice");
      const runAt = Date.parse(tpl.recurring_next_at);
      const anchor = Date.parse(`${r.start_date}T00:00:00Z`);
      const nextAt = nthPeriod(anchor, r.interval, r.interval_count, cycles);
      const ended = r.end_date && iso(nextAt).slice(0, 10) > r.end_date;
      if (!existing.exists) {
        tx.set(childRef, {
          ...strip(tpl), status: "draft", number: num.number, public_token: token(), parent_id: tpl.id,
          due_date: iso(runAt + r.due_in_days * DAY).slice(0, 10), issue_date: iso(runAt).slice(0, 10),
          created_at: iso(nowMs), reminders_sent: [], recurring: null, recurring_active: false, recurring_next_at: null, recurring_cycles: null,
          last_generated_id: null, last_generated_at: null, checkout_session_id: null, checkout_session_expires_at: null,
          // a coupon with duration "once" only applies to the first generated invoice
          ...(tpl.recurring_cycles > 0 && tpl.coupon_id ? { coupon_id: null, coupon_code: null, ...docTotals(tpl, { coupon: null }) } : {}),
        });
        num.commit();
      }
      tx.update(tplRef, { recurring_cycles: cycles, recurring_next_at: iso(nextAt), recurring_active: !ended, last_generated_id: childRef.id, last_generated_at: iso(nowMs) });
      return { accountId: tpl.account_id, channels: r.channels, invoiceId: childRef.id, number: existing.exists ? existing.data().number : num.number };
    });
    if (!made) return null;
    let delivery = null;
    try { delivery = await invoiceAction(made.accountId, made.invoiceId, "send", { channels: made.channels }); } catch (err) { delivery = { error: err.message }; }
    return { template: templateId, invoice: made.invoiceId, number: made.number || delivery?.number || null, delivery };
  }

  /** Recurring templates -> real invoices, one page at a time (the daily job). */
  async function runRecurring(nowMs, opts = {}) {
    const results = [];
    const page = await pageThrough(col("invoice").where("recurring_active", "==", true), opts, async (d) => {
      const t = d.data();
      if (!t.recurring || t.status !== "recurring" || !t.recurring_next_at || Date.parse(t.recurring_next_at) > nowMs) return;
      const r = await generateOne(d.id, nowMs);
      if (r) results.push(r);
    });
    return { results, ...page };
  }

  /** Recurring templates -> real invoices (every due template, however many). */
  async function generateRecurring(nowMs = clock()) {
    return (await runRecurring(nowMs)).results;
  }

  /** Overdue / upcoming reminders, one page at a time (the daily job). */
  async function runReminders(nowMs, opts = {}) {
    const cache = new Map();
    const results = [];
    const page = await pageThrough(col("invoice").where("status", "==", "sent"), opts, async (d) => {
      const inv = { id: d.id, ...d.data() };
      if (!inv.due_date || inv.reminders_paused) return;
      if (!cache.has(inv.account_id)) cache.set(inv.account_id, await getSettings(inv.account_id));
      const s = cache.get(inv.account_id);
      if (!s.reminders.enabled || !s.reminders.offsets.length) return;
      const due = reminderDue(inv, s.reminders.offsets, nowMs);
      if (!due) return;
      // Claim the reminder first, on the invoice as it is NOW: it may have been paid or voided since the query,
      // and two overlapping runs must not both send. Only reminder fields are written, never a stale copy.
      const ref = col("invoice").doc(inv.id);
      const claimed = await db.runTransaction(async (tx) => {
        const cur = await tx.get(ref);
        if (!cur.exists || cur.data().status !== "sent" || (cur.data().reminders_sent || []).includes(due.offset)) return false;
        tx.update(ref, { reminders_sent: [...new Set([...(cur.data().reminders_sent || []), due.offset, ...due.skipped])], last_reminder_at: iso(nowMs) });
        return true;
      });
      if (!claimed) return;
      const delivery = await deliver(inv.account_id, { kind: "invoice", doc: inv, channels: s.reminders.channels, reminder: due.offset });
      await ref.update({ last_delivery: { email: delivery.email || null, sms: delivery.sms || null, at: iso(nowMs), reminder: due.offset } });
      results.push({ invoice: inv.id, offset: due.offset, email: delivery.email?.ok || false, sms: delivery.sms?.ok || false });
    });
    return { results, ...page };
  }

  /** Overdue / upcoming reminders (every sent invoice, however many). */
  async function sendReminders(nowMs = clock()) {
    return (await runReminders(nowMs)).results;
  }

  // ----------------------------------------------------------- estimates ----
  async function estimateAction(accountId, id, action, payload = {}) {
    const est = await getOwned("estimate", accountId, id);
    const now = iso(clock());
    const ref = col("estimate").doc(id);
    if (action === "send") {
      // Same claim as invoices: a double click (or two tabs) delivers once, and only the send fields are written,
      // so an acceptance that lands meanwhile is never overwritten by a stale copy.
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
    /** Re-reads the estimate in a transaction, checks it, writes only the changed fields. */
    const updateEstimate = (check, patch) => db.runTransaction(async (tx) => {
      const snap = await tx.get(ref);
      const cur = snap.exists ? snap.data() : null;
      if (!cur || cur.account_id !== accountId) throw bad("Estimate not found.");
      check(cur);
      tx.update(ref, patch);
    });
    if (action === "void") {
      const check = (cur) => { if (cur.status === "invoiced") throw pre("This estimate was already turned into an invoice."); };
      check(est);
      await updateEstimate(check, { status: "void", voided_at: now });
      return { ok: true };
    }
    if (action === "mark_accepted") {
      const check = (cur) => { if (!["draft", "sent", "declined", "expired"].includes(cur.status)) throw pre(`Estimate is ${cur.status}.`); };
      check(est);
      await updateEstimate(check, { status: "accepted", accepted_at: now, accepted_by: "staff" });
      return { ok: true };
    }
    if (action === "convert") {
      const check = (cur) => {
        if (cur.status === "invoiced") throw pre("This estimate was already turned into an invoice.");
        if (cur.status === "void") throw pre("A void estimate cannot be invoiced.");
      };
      check(est);
      const settings = await getSettings(accountId);
      // One transaction: the estimate is re-checked, the invoice takes its number and is created, the estimate is
      // marked invoiced. A double click converts once.
      const invRef = col("invoice").doc();
      const number = await db.runTransaction(async (tx) => {
        const snap = await tx.get(ref);
        const cur = snap.exists ? snap.data() : null;
        if (!cur || cur.account_id !== accountId) throw bad("Estimate not found.");
        check(cur);
        // A GST estimate becomes a GST draft invoice, numbered when it is sent.
        const num = cur.gst ? { number: null, commit: () => {} } : await reserveNumber(tx, accountId, "invoice");
        tx.set(invRef, {
          account_id: accountId, customer_name: cur.customer_name, customer_email: cur.customer_email || "", customer_phone: cur.customer_phone || "", contact_id: cur.contact_id || null,
          customer_gstin: cur.customer_gstin || "", customer_state_code: cur.customer_state_code || "", customer_country: cur.customer_country || "", customer_address: cur.customer_address || "",
          title: cur.title === "Estimate" ? "Invoice" : cur.title, items: cur.items, discount_percent: cur.discount_percent || 0,
          tax_rate_id: cur.tax_rate_id || null, tax_name: cur.tax_name || "", tax_percent: cur.tax_percent || 0, coupon_code: cur.coupon_code || null, coupon_id: cur.coupon_id || null,
          subtotal_cents: cur.subtotal_cents, discount_cents: cur.discount_cents, coupon_discount_cents: cur.coupon_discount_cents || 0, tax_cents: cur.tax_cents, total_cents: cur.total_cents,
          gst: cur.gst || null, notes: cur.notes || "", currency: cur.currency || "usd", issue_date: today(), due_date: addDays(today(), termsDays(settings)),
          status: "draft", number: num.number, public_token: token(), reminders_sent: [], estimate_id: id, created_at: now,
        });
        num.commit();
        tx.update(ref, { status: "invoiced", invoice_id: invRef.id, invoiced_at: now });
        return num.number;
      });
      let delivery = null;
      if (payload.send) delivery = (await invoiceAction(accountId, invRef.id, "send", { channels: payload.channels || { email: true } })).delivery;
      return { ok: true, invoice_id: invRef.id, number, delivery };
    }
    throw bad("Unknown action.");
  }

  /** Sent estimates past their expiry date -> "expired", one page at a time (the daily job). */
  async function runEstimateExpiry(nowMs, opts = {}) {
    const day = iso(nowMs).slice(0, 10);
    let n = 0;
    const page = await pageThrough(col("estimate").where("status", "==", "sent"), opts, async (d) => {
      if (!(d.data().expires_on && d.data().expires_on < day)) return;
      // Re-check inside a transaction: the customer may have just accepted or declined it.
      const ref = col("estimate").doc(d.id);
      const expired = await db.runTransaction(async (tx) => {
        const cur = await tx.get(ref);
        if (!cur.exists || cur.data().status !== "sent") return false;
        tx.update(ref, { status: "expired", expired_at: iso(nowMs) });
        return true;
      });
      if (expired) n++;
    });
    return { results: n, ...page };
  }

  async function expireEstimates(nowMs = clock()) {
    return (await runEstimateExpiry(nowMs)).results;
  }

  // ---------------------------------------------------------- transactions ----
  async function recordManual(accountId, input) {
    const amount = cents(input.amount_cents, "Amount");
    if (amount <= 0) throw bad("Amount must be greater than zero.");
    const method = ["cash", "cheque", "bank_transfer", "other"].includes(input.method) ? input.method : "other";
    const status = input.status === "pending" ? "pending" : "succeeded";
    const { currency } = await getSettings(accountId);
    return recordTx({
      account_id: accountId, source: "manual", source_id: null, description: str(input.description, 200) || "Manual payment",
      customer_name: str(input.customer_name, 120), contact_id: input.contact_id ? String(input.contact_id).slice(0, 64) : null, amount_cents: amount, currency, status, method, mode: "manual", created_at: iso(clock()),
    });
  }

  async function refund(accountId, txId, { amountCents = null, reason = "" } = {}) {
    const tx = await getOwned("transaction", accountId, txId);
    if (!["succeeded", "partially_refunded"].includes(tx.status)) throw pre("Only succeeded payments can be refunded.");
    const already = Number(tx.refunded_cents || 0);
    const left = tx.amount_cents - already;
    const amount = amountCents == null || amountCents === "" ? left : cents(amountCents, "Refund amount");
    if (!(amount > 0 && amount <= left)) throw bad(`You can refund up to ${money(left, tx.currency)}.`);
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
    await col("transaction").doc(txId).update({ status, refunded_cents: refunded, refunded_at: iso(clock()), refund_reason: str(reason, 200), refund_ids: [...(tx.refund_ids || []), refundId].filter(Boolean) });
    await invoiceRefunded(tx, status, accountId);
    const cn = await creditForRefund(tx, amount, refunded, str(reason, 200));
    return { ok: true, status, refunded_cents: refunded, ...(cn?.credit_note ? { credit_note: { id: cn.credit_note.id, number: cn.credit_note.number } } : {}) };
  }

  // ---------------------------------------------------------- credit notes ----
  /**
   * P5-1: issues a credit note against an issued invoice, in one transaction with its number (own series: CN-1001, or
   * <prefix>/<FY>/<seq> for GST invoices) and the invoice's running credit total, so two notes can never credit more
   * than the invoice. `amountCents` (tax included) null = everything not credited yet. The note's lines and tax are
   * the invoice's own, split in proportion (gst.creditLines); for a GST invoice it carries the same supply, seller
   * and buyer, so it lands in the right GSTR-1 table.
   *   source "manual": staff, from the invoice (it lowers what the customer owes);
   *   source "refund": money given back (the invoice's refund status says so; what is owed does not change);
   *   source "void":   an issued GST invoice was voided.
   * `id` makes it idempotent (a refund recorded twice issues one note). Returns { credit_note } | { duplicate } | { skipped }.
   */
  async function issueCreditNote(accountId, invoiceId, { amountCents = null, reason = "", source = "manual", id = null, refundTxId = null, testMode = false } = {}) {
    const invRef = col("invoice").doc(invoiceId);
    const cnRef = id ? col("credit_note").doc(id) : col("credit_note").doc();
    const now = clock();
    return db.runTransaction(async (tx) => {
      if (id) {
        const ex = await tx.get(cnRef);
        if (ex.exists) return { duplicate: true, credit_note: { id: cnRef.id, ...ex.data() } };
      }
      const snap = await tx.get(invRef);
      if (!snap.exists || snap.data().account_id !== accountId) throw bad("Invoice not found.");
      const inv = snap.data();
      if (!inv.number || ["draft", "recurring"].includes(inv.status) || inv.number === "RECURRING") throw pre("Only an invoice that was sent can get a credit note.");
      const lines = inv.gst?.lines?.length ? inv.gst.lines : gst.legacyLines(inv);
      const total = lines.reduce((a, l) => a + (Number(l.total_minor) || 0), 0);
      const credited = Number(inv.credited_cents) || 0;
      const room = Math.max(total - credited, 0);
      if (room <= 0) {
        if (source === "manual") throw pre("This invoice has already been fully credited.");
        return { skipped: "fully_credited" };
      }
      if (source === "manual" && amountCents !== null && amountCents > room) throw bad(`You can credit at most ${money(room, inv.currency)} on this invoice.`);
      const amount = amountCents === null ? room : Math.min(amountCents, room);
      const c = gst.creditLines(lines, inv.credit_lines || [], amount);
      const day = gst.istDate(now);
      const num = await reserveNumber(tx, accountId, "credit_note", inv.gst ? { gstDate: day } : {});
      const note = {
        account_id: accountId, invoice_id: invoiceId, invoice_number: inv.number, invoice_date: inv.issue_date || String(inv.created_at || "").slice(0, 10),
        invoice_total_minor: Number(inv.total_cents) || 0, number: num.number, date: day, status: "issued", reason: str(reason, 200) || "Credit note", source,
        refund_transaction_id: refundTxId, customer_name: inv.customer_name || "", customer_email: inv.customer_email || "", customer_phone: inv.customer_phone || "",
        contact_id: inv.contact_id || null, currency: inv.currency || "usd", lines: c.lines,
        subtotal_cents: c.totals.taxable_minor, tax_cents: c.totals.tax_minor, total_cents: c.totals.total_minor, tax_name: inv.tax_name || "",
        gst: inv.gst ? { version: inv.gst.version || 1, supply: inv.gst.supply, seller: inv.gst.seller, buyer: inv.gst.buyer, lines: c.lines, totals: c.totals } : null,
        test_mode: Boolean(testMode || inv.paid_test_mode), public_token: token(), created_at: iso(now),
      };
      tx.set(cnRef, note);
      num.commit();
      const patch = { credited_cents: credited + c.totals.total_minor, credit_lines: c.credited, credit_note_ids: [...(inv.credit_note_ids || []), cnRef.id], last_credit_note_at: iso(now) };
      if (source === "manual") {
        const open = (Number(inv.credited_open_cents) || 0) + c.totals.total_minor;
        patch.credited_open_cents = open;
        const after = { ...inv, ...patch };
        if (["sent", "partially_paid"].includes(inv.status)) {
          patch.amount_due_cents = invoiceDue(after);
          // Nothing paid and nothing left to pay: the invoice is closed by the note.
          if (!(Number(inv.amount_paid_cents) > 0) && invoiceOwed(after) <= 0) Object.assign(patch, { status: "void", voided_at: iso(now), void_reason: "credited", checkout_session_id: null, checkout_session_expires_at: null });
          else if (invoiceDue(after) <= 0) Object.assign(patch, { status: "paid", paid_at: inv.paid_at || iso(now), needs_review: false, review_reason: null });
        }
      }
      tx.update(invRef, { ...patch, ...auditStamp() });
      return { credit_note: { id: cnRef.id, ...note } };
    });
  }

  /** A refund of an invoice payment (or of a payment-link payment that issued one) issues a credit note for it. */
  async function creditForRefund(txRow, amount, refundedAfter, reason = "") {
    const invoiceId = txRow.source === "invoice" ? txRow.source_id : txRow.invoice_id || null;
    if (!invoiceId || txRow.duplicate_payment || !(amount > 0)) return null;
    try {
      return await issueCreditNote(txRow.account_id, invoiceId, {
        amountCents: amount, reason: reason || "Refund", source: "refund", id: `cn_${txRow.id}_${refundedAfter}`, refundTxId: txRow.id, testMode: isTestPayment(txRow),
      });
    } catch (err) {
      // The refund itself went through; the note can be issued by hand from the invoice.
      console.warn(`[payments] credit note for refund of ${txRow.id} not issued:`, err.message);
      return null;
    }
  }

  /**
   * A refund of an invoice payment moves the invoice to refunded / partially refunded (only that field is written).
   * Refunding a duplicate payment leaves the invoice alone (it is still paid by its first payment), and an invoice
   * paid in several parts is only partially refunded by one of them.
   */
  async function invoiceRefunded(tx, txStatus, accountId) {
    if (tx.source !== "invoice" || !tx.source_id || tx.duplicate_payment) return;
    const ref = col("invoice").doc(tx.source_id);
    const inv = await ref.get();
    if (!inv.exists || inv.data().account_id !== accountId) return;
    const status = txStatus === "refunded" && paymentIds(inv.data()).length > 1 ? "partially_refunded" : txStatus;
    await ref.update({ status });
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
    const patch = atPeriodEnd && ["active", "trialing"].includes(sub.status)
      ? { cancel_at_period_end: true, cancel_requested_at: now }
      : { status: "canceled", canceled_at: now, ended_at: now, cancel_at_period_end: false };
    await col("subscription").doc(id).update(patch);
    const next = { ...strip(sub), ...patch };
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
    await col("subscription").doc(id).update({ cancel_at_period_end: false, cancel_requested_at: null });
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
      contact_id: customer.contact_id || null, price_cents: item.price_cents, interval, interval_count: count, currency: item.currency || product.currency || "usd",
      status: trialDays > 0 ? "trialing" : "active", mode, anchor_at: iso(anchor), cycles: trialDays > 0 ? 0 : 1,
      current_period_start: iso(nowMs), current_period_end: iso(first), next_billing_at: iso(first),
      cancel_at_period_end: false, retry_count: 0, next_retry_at: null, created_at: iso(nowMs), ...extra,
    };
  }

  const RENEWABLE = ["active", "trialing", "past_due"];

  /**
   * One test-mode renewal (or dunning retry), resume-safe (B7): the subscription is claimed in a transaction (still
   * due, not claimed by another run in the last few minutes), the charge has an idempotency key per cycle and retry,
   * the transaction id is deterministic (a re-run overwrites the same record), and only the subscription's own fields
   * are written afterwards. Returns { id, result } or null when there was nothing to do.
   */
  async function renewOne(subId, nowMs, settings) {
    const ref = col("subscription").doc(subId);
    const sub = await db.runTransaction(async (tx) => {
      const snap = await tx.get(ref);
      if (!snap.exists) return null;
      const cur = { id: subId, ...snap.data() };
      if (cur.mode === "stripe" || !RENEWABLE.includes(cur.status)) return null;
      const dueAt = cur.status === "past_due" ? cur.next_retry_at : cur.next_billing_at;
      if (!dueAt || Date.parse(dueAt) > nowMs) return null;
      if (cur.renew_lock_until && Date.parse(cur.renew_lock_until) > clock()) return null;
      tx.update(ref, { renew_lock_until: iso(clock() + RENEW_LOCK_MS) });
      return cur;
    });
    if (!sub) return null;
    const write = async (patch) => {
      await ref.update({ ...patch, renew_lock_until: null });
      return { ...strip(sub), ...patch, renew_lock_until: null };
    };
    if (sub.cancel_at_period_end) {
      const ended = await write({ status: "canceled", canceled_at: iso(nowMs), ended_at: sub.next_billing_at, cancel_at_period_end: false });
      await subscriptionWritten(sub.id, sub, ended);
      return { id: sub.id, result: "canceled_at_period_end" };
    }
    const cycle = sub.cycles || 0;
    const attempt = sub.retry_count || 0;
    const charge = await provider.charge({
      customerId: null, paymentMethodId: null, behavior: sub.mock_behavior || "ok", amount: sub.price_cents, currency: sub.currency || "usd",
      description: `${sub.product_name} subscription`, idempotencyKey: `paysub:${sub.account_id}:${sub.id}:${cycle}:${attempt}`,
    });
    const txBase = {
      id: `paysub_${sub.id}_${cycle}_${attempt}`,
      account_id: sub.account_id, source: "subscription", source_id: sub.id, description: `${sub.product_name} - renewal`, customer_name: sub.customer_name, customer_email: sub.customer_email || "",
      contact_id: sub.contact_id || null, amount_cents: sub.price_cents, currency: sub.currency || "usd", method: sub.card_label || "card", mode: "test", created_at: iso(nowMs),
    };
    if (charge.ok) {
      await recordTx({ ...txBase, status: "succeeded", provider_charge_id: charge.id });
      const anchor = Date.parse(sub.anchor_at || sub.created_at);
      const cycles = cycle + 1;
      const next = nthPeriod(anchor, sub.interval, sub.interval_count || 1, cycles);
      await write({ status: "active", cycles, current_period_start: sub.next_billing_at, current_period_end: iso(next), next_billing_at: iso(next), retry_count: 0, next_retry_at: null, last_payment_at: iso(nowMs), last_failure: null });
      return { id: sub.id, result: "paid" };
    }
    await recordTx({ ...txBase, status: "failed", failure_message: charge.failure_message || "Payment failed." });
    const retries = attempt + 1;
    const plan = settings.subscriptions.retry_days;
    if (retries > plan.length) {
      const final = settings.subscriptions.final_action === "unpaid" ? "unpaid" : "canceled";
      const ended = await write({ status: final, retry_count: retries, next_retry_at: null, last_failure: charge.failure_message || "Payment failed.", ...(final === "canceled" ? { canceled_at: iso(nowMs), ended_at: iso(nowMs) } : {}) });
      await subscriptionWritten(sub.id, sub, ended);
      return { id: sub.id, result: final };
    }
    await write({ status: "past_due", retry_count: retries, next_retry_at: iso(nowMs + plan[retries - 1] * DAY), past_due_since: sub.past_due_since || iso(nowMs), last_failure: charge.failure_message || "Payment failed." });
    return { id: sub.id, result: "past_due" };
  }

  /**
   * Test-mode renewals + dunning, one page at a time (the daily job). Stripe-mode subscriptions are renewed by Stripe
   * and synced by the webhook. Due = active/trialing with next_billing_at <= now, or past_due with next_retry_at <= now.
   * A sub-account whose test mode is off (it went live, or turned test mode off) is not charged in test mode (B14).
   * Cursor: { status, after }.
   */
  async function runRenewals(nowMs, { after = null, deadline = Infinity, pageSize = TICK_PAGE, errors = [] } = {}) {
    const results = [];
    const settingsCache = new Map();
    const testOn = new Map();
    const start = after && RENEWABLE.includes(after.status) ? RENEWABLE.indexOf(after.status) : 0;
    for (const status of RENEWABLE.slice(start)) {
      const from = after && after.status === status ? after.after || null : null;
      const page = await pageThrough(col("subscription").where("status", "==", status), { after: from, deadline, pageSize, errors }, async (d) => {
        const sub = d.data();
        if (sub.mode === "stripe") return;
        const dueAt = status === "past_due" ? sub.next_retry_at : sub.next_billing_at;
        if (!dueAt || Date.parse(dueAt) > nowMs) return;
        if (!settingsCache.has(sub.account_id)) settingsCache.set(sub.account_id, await getSettings(sub.account_id));
        const settings = settingsCache.get(sub.account_id);
        if (!testOn.has(sub.account_id)) {
          const conn = await connection(sub.account_id, settings);
          testOn.set(sub.account_id, conn.mode === "test" && conn.connected);
        }
        if (!testOn.get(sub.account_id)) return;
        const r = await renewOne(d.id, nowMs, settings);
        if (r) results.push(r);
      });
      if (!page.complete) return { results, complete: false, cursor: { status, after: page.cursor } };
    }
    return { results, complete: true, cursor: null };
  }

  async function renewSubscriptions(nowMs = clock()) {
    return (await runRenewals(nowMs)).results;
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
  /**
   * Payments page totals. Test-mode money (mock test cards, Stripe test keys) is not revenue (B14): it is left out of
   * every figure and reported separately as test_*.
   */
  async function stats(accountId) {
    const [tx, invoices, subs] = await Promise.all([list("transaction", accountId), list("invoice", accountId), list("subscription", accountId)]);
    const collected = tx.filter((t) => ["succeeded", "partially_refunded"].includes(t.status));
    const ok = collected.filter((t) => !isTestPayment(t));
    const test = collected.filter((t) => isTestPayment(t));
    const net = (t) => t.amount_cents - Number(t.refunded_cents || 0);
    const monthStart = `${today().slice(0, 7)}-01`;
    const running = subs.filter((s) => ["active", "trialing", "past_due"].includes(s.status));
    const live = running.filter((s) => !isTestPayment(s));
    const open = invoices.filter((i) => ["sent", "partially_paid"].includes(i.status));
    return {
      gross_cents: ok.reduce((s, t) => s + net(t), 0),
      month_cents: ok.filter((t) => (t.created_at || "") >= monthStart).reduce((s, t) => s + net(t), 0),
      transactions: ok.length,
      outstanding_cents: open.reduce((s, i) => s + invoiceDue(i), 0),
      draft_cents: invoices.filter((i) => i.status === "draft").reduce((s, i) => s + i.total_cents, 0),
      overdue: open.filter((i) => i.due_date && i.due_date < today()).length,
      needs_review: invoices.filter((i) => i.needs_review).length,
      active_subscriptions: live.length,
      mrr_cents: live.filter((s) => s.status !== "past_due").reduce((s, x) => s + monthlyValue(x.price_cents, x.interval, x.interval_count), 0),
      test_gross_cents: test.reduce((s, t) => s + net(t), 0),
      test_transactions: test.length,
      test_subscriptions: running.length - live.length,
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
    return docTotals(doc, { coupon, discountPercent: 0 });
  }

  /**
   * What the public page shows of a document's GST: title (Tax Invoice / Bill of Supply), seller and buyer GSTIN and
   * state, place of supply, per-line HSN/SAC, rate and tax, the CGST / SGST / IGST totals, the amount in words and
   * the notes the law asks for. Null for a document without GST.
   */
  function gstView(doc, g = doc.gst, kind = "invoice") {
    if (!g?.supply) return null;
    const pos = g.supply.place_of_supply || {};
    return {
      title: gst.docTitle(g, kind), tax: g.supply.tax, b2b: Boolean(g.supply.b2b), export: Boolean(g.supply.export),
      place_of_supply: g.supply.export ? `Outside India (${g.supply.country})` : gst.posLabel(pos.code),
      seller: { gstin: g.seller?.gstin || "", legal_name: g.seller?.legal_name || "", state: gst.stateName(g.seller?.state_code), state_code: g.seller?.state_code || "", registration: g.seller?.registration || "" },
      buyer: { gstin: g.buyer?.gstin || "", state: gst.stateName(g.buyer?.state_code), state_code: g.buyer?.state_code || "", country: g.buyer?.country || "IN" },
      lines: (g.lines || []).map((l) => ({ name: l.name, hsn_sac: l.hsn_sac, qty: l.qty, unit_minor: l.unit_minor, gst_rate: l.gst_rate, taxable_minor: l.taxable_minor, tax_minor: l.tax_minor, total_minor: l.total_minor })),
      totals: g.totals, summary: gst.rateSummary(g.lines || []), notes: gst.docNotes(g),
      amount_in_words: gst.amountInWords(g.totals?.total_minor ?? 0, doc.currency || "inr"),
    };
  }

  async function getPublic(type, tokenValue, { couponCode = null } = {}) {
    if (!PUBLIC_TYPES.includes(type)) throw bad("Unknown payment page.");
    const doc = await findByToken(type, tokenValue);
    const settings = await getSettings(doc.account_id);
    const conn = await connection(doc.account_id, settings);
    const business = await businessFor(doc.account_id, settings);
    let totals = { subtotal_cents: doc.subtotal_cents, discount_cents: doc.discount_cents || 0, tax_cents: doc.tax_cents || 0, total_cents: doc.total_cents };
    let coupon = null;
    let g = doc.gst || null;
    if (type === "link" && couponCode) {
      if (!doc.allow_coupons) throw pre("Coupons cannot be used on this payment.");
      const c = await usableCoupon(doc.account_id, couponCode);
      const t = linkTotals(doc, c);
      totals = { subtotal_cents: t.subtotal_cents, discount_cents: t.discount_cents, tax_cents: t.tax_cents, total_cents: t.total_cents, coupon_discount_cents: t.coupon_discount_cents };
      if (t.gst) g = t.gst;
      coupon = { code: c.code, name: c.name, discount_cents: t.coupon_discount_cents };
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
      business_address: business.address || "", customer_gstin: doc.customer_gstin || "", gst: gstView({ ...doc, ...totals }, g, type === "estimate" ? "estimate" : "invoice"),
      currency: doc.currency || "usd", status, due_date: doc.due_date || null, expires_on: doc.expires_on || null, notes: doc.notes || "",
      payments_ready: conn.connected && (conn.mode === "test" || conn.server_ready),
      mode: conn.mode, test_mode: conn.mode !== "stripe" || !conn.livemode,
      allow_coupons: type === "link" ? Boolean(doc.allow_coupons) : false, collect_phone: Boolean(doc.collect_phone),
      recurring: recurring.length > 0, recurring_items: recurring,
      accepted_at: doc.accepted_at || null, accepted_name: doc.accepted_name || null, invoice_paid_at: doc.paid_at || null,
      // Invoices: what was paid so far and what is still owed (a partly paid invoice is paid off with its balance).
      ...(type === "invoice" ? { amount_paid_cents: Number(doc.amount_paid_cents) || 0, amount_due_cents: invoiceDue(doc), on_hold: doc.review_reason === "currency_mismatch" } : {}),
      test_cards: conn.mode === "test" ? [{ number: "4242 4242 4242 4242", note: "Succeeds" }, { number: "4000 0000 0000 0002", note: "Declined" }, { number: "4000 0000 0000 9995", note: "Insufficient funds" }] : [],
    };
  }

  function payable(type, doc) {
    if (type === "invoice" && ["paid", "void", "refunded", "partially_refunded"].includes(doc.status)) throw pre(`This invoice is ${doc.status.replace("_", " ")}.`);
    if (type === "invoice" && doc.status === "draft") throw pre("This invoice has not been sent yet.");
    if (type === "invoice" && doc.review_reason === "currency_mismatch") throw pre("This invoice is being reviewed by the business. Please contact them before paying again.");
    if (type === "invoice" && !(invoiceDue(doc) > 0) && Number(doc.total_cents) > 0) throw pre("Nothing is left to pay on this invoice.");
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

  async function markPaid({ type, doc, amount, currency = null, livemode = null, payer, method, mode, couponId = null, chargeId = null, paymentIntent = null, txId = null, stripeSub = null, mockBehavior = null }) {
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
      return await recordPaid({ type, doc, amount, currency, livemode, payer, method, mode, couponId, chargeId, paymentIntent, txId, stripeSub, mockBehavior });
    } catch (err) {
      if (txId) await col("transaction").doc(txId).delete().catch(() => {}); // let the retry record it
      throw err;
    }
  }

  async function recordPaid({ type, doc, amount, currency, livemode, payer, method, mode, couponId, chargeId, paymentIntent, txId, stripeSub, mockBehavior }) {
    const now = iso(clock());
    const contactId = doc.contact_id || (await payerContactId(doc.account_id, payer));
    if (contactId && !doc.contact_id) doc = { ...doc, contact_id: contactId };
    const tx = await recordTx({
      id: txId || undefined,
      account_id: doc.account_id, source: type, source_id: doc.id, description: type === "invoice" ? `${doc.number} - ${doc.title || "Invoice"}` : doc.title || doc.name,
      customer_name: payer.name, customer_email: payer.email || "", customer_phone: payer.phone || "", contact_id: doc.contact_id || null,
      amount_cents: amount, currency: String(currency || doc.currency || "usd").toLowerCase(), method, status: "succeeded", mode,
      ...(typeof livemode === "boolean" ? { livemode } : {}),
      provider_charge_id: chargeId, provider_payment_intent: paymentIntent, coupon_id: couponId, created_at: now,
    });
    if (type === "invoice") {
      // B15: the payment is compared with what the invoice still owes (and its currency) before it counts as paid.
      const settled = await settleInvoice(doc.id, { txId: tx.id, amount, currency, method, contactId, testMode: isTestPayment({ mode, livemode }) });
      if (settled.duplicate_payment) return { ok: true, id: tx.id, duplicate_payment: true };
      if (couponId && settled.first) await redeemCoupon(couponId);
      return { ok: true, id: tx.id, invoice_status: settled.status || null };
    }
    let invoiceId = null;
    if (type === "link") {
      for (const [k, item] of doc.items.entries()) {
        if (!item.product_id) continue;
        const prod = await col("product").doc(item.product_id).get();
        if (!prod.exists || prod.data().account_id !== doc.account_id || prod.data().interval === "one_time") continue;
        const product = { id: item.product_id, ...prod.data() };
        const unit = itemGross(doc, k);
        const extra = { source_link_id: doc.id, first_transaction_id: tx.id };
        if (mode === "stripe") Object.assign(extra, { stripe_subscription_id: stripeSub?.id || null, stripe_customer_id: stripeSub?.customer || null, ...(typeof livemode === "boolean" ? { livemode } : {}) });
        else Object.assign(extra, { mock_behavior: mockBehavior || "ok", card_label: method });
        const row = newSubscription({ accountId: doc.account_id, product, item: { price_cents: unit, currency: doc.currency || "usd" }, customer: { ...payer, contact_id: doc.contact_id || null }, mode, extra });
        const subRef = await col("subscription").add(row);
        await subscriptionWritten(subRef.id, null, row);
      }
      // GST: the payment is the time of supply, so a paid tax invoice is issued for it (and is what a refund credits).
      if (doc.gst) {
        invoiceId = await issueLinkInvoice(doc, { txId: tx.id, amount, couponId, payer, method, testMode: isTestPayment({ mode, livemode }) })
          .catch((err) => { console.error(`[payments] tax invoice for payment ${tx.id} not issued:`, err.message); return null; });
      }
    }
    if (couponId) await redeemCoupon(couponId);
    return { ok: true, id: tx.id, ...(invoiceId ? { invoice_id: invoiceId } : {}) };
  }

  /**
   * The tax invoice for a payment-link payment (GST accounts): created paid, numbered in the financial year's series,
   * with the coupon the payer used. Deterministic id per payment, so a replayed payment issues it once.
   */
  async function issueLinkInvoice(link, { txId, amount, couponId, payer, method, testMode }) {
    const ref = col("invoice").doc(`pl_${txId}`);
    const coupon = couponId ? await col("coupon").doc(couponId).get().then((s) => (s.exists ? { id: s.id, ...s.data() } : null)).catch(() => null) : null;
    const t = linkTotals(link, coupon);
    const nowIso = iso(clock());
    await db.runTransaction(async (tx) => {
      const ex = await tx.get(ref);
      if (ex.exists) return;
      const day = gst.istDate(clock());
      const num = await reserveNumber(tx, link.account_id, "invoice", { gstDate: day });
      tx.set(ref, {
        account_id: link.account_id, customer_name: payer.name || payer.email || "Customer", customer_email: payer.email || "", customer_phone: payer.phone || "",
        contact_id: link.contact_id || null, customer_gstin: "", customer_state_code: link.gst.buyer?.state_code || link.gst.seller?.state_code || "", customer_country: "IN", customer_address: "",
        title: link.name || "Payment", items: link.items, discount_percent: 0, coupon_code: coupon?.code || null, coupon_id: coupon?.id || null,
        ...t, notes: "", currency: link.currency || "usd", status: "paid", number: num.number, issue_date: day, due_date: day, issued_at: nowIso, sent_at: null,
        paid_at: nowIso, paid_via: method, amount_paid_cents: amount, amount_due_cents: 0, transaction_id: txId, payment_transaction_ids: [txId],
        needs_review: amount !== t.total_cents, review_reason: amount === t.total_cents ? null : amount < t.total_cents ? "underpaid" : "overpaid",
        paid_test_mode: Boolean(testMode), public_token: token(), reminders_sent: [], source: "payment_link", link_id: link.id, created_at: nowIso,
      });
      num.commit();
    });
    await col("transaction").doc(txId).update({ invoice_id: ref.id }).catch(() => {});
    return ref.id;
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
    let amount = type === "invoice" ? invoiceDue(doc) : doc.total_cents;
    if (type === "link" && payer.coupon_code) {
      if (!doc.allow_coupons) throw pre("Coupons cannot be used on this payment.");
      coupon = await usableCoupon(doc.account_id, payer.coupon_code);
      amount = linkTotals(doc, coupon).total_cents;
    }

    // Invoices: re-check the status and claim a short payment lock in one transaction, so a double submit (or a
    // second tab) cannot charge an invoice twice or pay one that was paid a moment ago. The amount is what the
    // invoice owes NOW (its balance, when it was partly paid).
    const lockRef = type === "invoice" ? col("invoice").doc(doc.id) : null;
    if (lockRef) {
      amount = await db.runTransaction(async (tx) => {
        const snap = await tx.get(lockRef);
        if (!snap.exists) throw bad("This payment page does not exist.");
        const cur = snap.data();
        payable("invoice", cur);
        if (cur.pay_lock_until && Date.parse(cur.pay_lock_until) > clock()) throw pre("A payment for this invoice is already being processed. Refresh the page in a moment.");
        tx.update(lockRef, { pay_lock_until: iso(clock() + PAY_LOCK_MS) });
        return invoiceDue(cur);
      });
    }
    try {
      const attachFail = core.attachFailure(v.card.behavior);
      const out = attachFail
        ? { ok: false, failure_message: attachFail.message }
        : await provider.charge({
          customerId: null, paymentMethodId: null, behavior: v.card.behavior, amount, currency: doc.currency || "usd",
          description: doc.title || doc.name, idempotencyKey: payer.idempotency_key ? `${type}:${doc.id}:${str(payer.idempotency_key, 80)}` : `${type}:${doc.id}:${tokenValue}:${v.card.last4}:${clock()}`,
          connectedAccount: conn.account_id,
        });
      const method = `${v.card.brand} •••• ${v.card.last4}`;
      if (!out.ok) {
        await recordTx({
          account_id: doc.account_id, source: type, source_id: doc.id, description: doc.title || doc.name, customer_name: who.name, customer_email: who.email,
          amount_cents: amount, currency: doc.currency || "usd", method, status: "failed", mode: "test", failure_message: out.failure_message, created_at: iso(clock()),
        });
        throw pre(out.failure_message || "Your card was declined.");
      }
      // With the page's idempotency key, a retried / double submit gets the same charge back and records it once.
      const txId = payer.idempotency_key && out.id ? `test_${String(out.id).replace(/[^A-Za-z0-9_-]/g, "")}` : null;
      await markPaid({ type, doc, amount, currency: doc.currency || "usd", payer: who, method, mode: "test", couponId: coupon?.id || (type === "invoice" ? doc.coupon_id : null), chargeId: out.id, txId, mockBehavior: v.card.behavior });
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
    const invoiceAmount = type === "invoice" ? invoiceDue(doc) : null;
    // Invoices: a second click / second tab reuses the open Checkout Session instead of opening another one that
    // could be paid as well. A session that was already completed means the invoice is paid. A session for another
    // amount (the invoice changed, or was partly paid since) is expired, never reused (B15).
    if (type === "invoice" && doc.checkout_session_id && Date.parse(doc.checkout_session_expires_at || "") > clock() && stripe.retrieveCheckoutSession) {
      const prev = await stripe.retrieveCheckoutSession(conn.account_id, doc.checkout_session_id).catch(() => null);
      if (prev && (prev.status === "complete" || prev.payment_status === "paid")) {
        await applyCheckoutSession(prev, conn.account_id).catch(() => null);
        throw pre("This invoice has already been paid.");
      }
      const sameAmount = prev && Number(prev.amount_total) === invoiceAmount && String(prev.currency || doc.currency || "usd").toLowerCase() === String(doc.currency || "usd").toLowerCase();
      if (prev && prev.status === "open" && prev.url && sameAmount) return { ok: true, url: prev.url, session_id: prev.id, reused: true };
      if (prev && prev.status === "open") await closeCheckoutSession(doc.account_id, prev.id);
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
      params.mode = "subscription";
      params.line_items = doc.items.map((item, k) => {
        const rec = recurringItems.find((r) => r.item === item);
        // The price of one unit including its tax (GST per line, or the flat rate).
        return {
          quantity: item.qty,
          price_data: { currency: doc.currency || "usd", unit_amount: doc.gst ? Math.round(itemGross(doc, k) / Math.max(item.qty, 1)) : Math.round(item.unit_cents * (1 + (doc.tax_percent || 0) / 100)), product_data: { name: item.name }, ...(rec ? { recurring: { interval: rec.product.interval, interval_count: rec.product.interval_count || 1 } } : {}) },
        };
      });
      const trial = Math.max(...recurringItems.map((r) => Number(r.product.trial_days || 0)));
      params.subscription_data = { metadata: meta, ...(trial > 0 ? { trial_period_days: trial } : {}) };
      if (coupon) {
        const c = await stripe.createCoupon(conn.account_id, coupon.type === "percent" ? { percentOff: coupon.value, name: coupon.code } : { amountOffCents: coupon.value, name: coupon.code });
        params.discounts = [{ coupon: c.id }];
      }
    } else {
      const totals = type === "link" ? linkTotals(doc, coupon) : { total_cents: invoiceAmount };
      if (!(totals.total_cents >= 50)) throw pre("The amount is too small to pay by card.");
      params.mode = "payment";
      params.line_items = [{ quantity: 1, price_data: { currency: doc.currency || "usd", unit_amount: totals.total_cents, product_data: { name: type === "invoice" ? `${doc.title || "Invoice"} ${doc.number}` : doc.name, description: doc.items.map((i) => `${i.name} x ${i.qty}`).join(", ").slice(0, 400) || undefined } } }];
      params.payment_intent_data = { metadata: meta, description: type === "invoice" ? `Invoice ${doc.number}` : doc.name };
    }
    const s = await stripe.createCheckoutSession(conn.account_id, params);
    if (type === "invoice") {
      // Stripe Checkout Sessions stay open for 24 hours; reuse this one for 23 (while the amount is the same).
      await col("invoice").doc(doc.id).update({ checkout_session_id: s.id, checkout_session_expires_at: iso(clock() + 23 * 3600000), checkout_amount_cents: invoiceAmount }).catch(() => {});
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
    const out = await markPaid({
      type: meta.source_type, doc, amount: Number(session.amount_total || 0), currency: session.currency || null,
      livemode: typeof session.livemode === "boolean" ? session.livemode : null, payer, method: "Stripe Checkout", mode: "stripe",
      couponId: meta.coupon_id || null, paymentIntent: pi, txId: `stripe_${session.id}`, stripeSub: sub,
    });
    // Subscription events that arrived before this session (invoice.paid often does) were parked: apply them now.
    if (sub?.id) await replayParked(sub.id).catch((err) => console.warn(`[payments] parked events for ${sub.id} not replayed yet:`, err.message));
    return out;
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
    // Only the response fields are written, on the estimate as it is now (staff may have voided or converted it).
    const ref = col("estimate").doc(est.id);
    await db.runTransaction(async (tx) => {
      const snap = await tx.get(ref);
      const cur = snap.exists ? snap.data() : {};
      if (!["sent", "declined"].includes(cur.status) || (!accept && cur.status === "declined")) throw pre(`This estimate is ${cur.status || "no longer available"}.`);
      tx.update(ref, accept
        ? { status: "accepted", accepted_at: now, accepted_name: signer, accepted_by: "customer" }
        : { status: "declined", declined_at: now, declined_reason: str(reason, 500) });
    });
    // The team's bell and email. Never throws: the customer's answer is saved already.
    if (estimateAnswered) await estimateAnswered(est.id, est, { accepted: accept, name: signer, reason: str(reason, 500), at: now });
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

  const idOf = (v) => (typeof v === "string" ? v : v?.id || null);
  /** The Stripe subscription a Stripe invoice belongs to (any API version: Basil moved it under `parent`). */
  const invoiceSubscriptionId = (obj) => idOf(obj.subscription) || idOf(obj.parent?.subscription_details?.subscription) || idOf(obj.subscription_details?.subscription) || null;
  /** Our metadata on a Stripe subscription, or copied by Stripe onto its invoices; null when it is not ours. */
  const nirantarMeta = (obj) => {
    const m = obj.parent?.subscription_details?.metadata || obj.subscription_details?.metadata || obj.metadata || null;
    return m && m.app === "nirantar" ? m : null;
  };

  /** Our PaySubscription for a Stripe subscription id, when the event comes from the connected account that owns it. */
  async function findSubscription(sid, acct) {
    if (!sid) return null;
    const snap = await col("subscription").where("stripe_subscription_id", "==", sid).limit(1).get();
    if (snap.empty) return null;
    const s = { id: snap.docs[0].id, ...snap.docs[0].data() };
    const settings = await getSettings(s.account_id);
    return settings.stripe?.account_id === acct ? s : null;
  }

  /**
   * C12: the payment behind a Stripe invoice. Since API 2025-03-31.basil (the SDK pins 2025-08-27.basil) an Invoice
   * has no `payment_intent` / `charge`: its payments are InvoicePayment objects ({ status, is_default, payment: { type,
   * payment_intent | charge } }), in `invoice.payments` only when expanded, else listed by GET /v1/invoice_payments
   * ?invoice=<id>. Older payloads still carry the fields. A failure to ask Stripe throws (the webhook fails and Stripe
   * retries), so a renewal is never recorded without the ids its refunds and disputes are matched by.
   */
  async function invoicePaymentRefs(obj, acct) {
    const none = { paymentIntent: null, chargeId: null };
    const legacy = { paymentIntent: idOf(obj.payment_intent), chargeId: idOf(obj.charge) };
    if (legacy.paymentIntent || legacy.chargeId) return legacy;
    const pick = (list) => {
      const paid = (Array.isArray(list) ? list : []).filter((p) => p && (!p.status || p.status === "paid"));
      const p = paid.find((x) => x.is_default) || paid[0];
      const r = { paymentIntent: idOf(p?.payment?.payment_intent), chargeId: idOf(p?.payment?.charge) };
      return r.paymentIntent || r.chargeId ? r : null;
    };
    const inline = pick(obj.payments?.data);
    if (inline) return inline;
    if (!(Number(obj.amount_paid) > 0) || !obj.id || !acct || !stripeReady() || !stripe.listInvoicePayments) return none;
    return pick(await stripe.listInvoicePayments(acct, obj.id)) || none;
  }

  /** What a parked event keeps of the Stripe object: ids, amounts, periods, our metadata. No customer details. */
  function slimEvent(event) {
    const o = event.data?.object || {};
    const meta = (m) => (m ? { app: m.app || null, account_id: m.account_id || null, source_type: m.source_type || null, source_id: m.source_id || null } : null);
    const sid = o.object === "subscription" ? null : invoiceSubscriptionId(o);
    const object = {
      id: o.id, object: o.object, status: o.status, billing_reason: o.billing_reason, currency: o.currency, livemode: o.livemode,
      amount_paid: o.amount_paid, amount_due: o.amount_due, attempt_count: o.attempt_count, next_payment_attempt: o.next_payment_attempt,
      payment_intent: idOf(o.payment_intent), charge: idOf(o.charge),
      payments: Array.isArray(o.payments?.data) ? { data: o.payments.data.map((p) => ({ status: p.status, is_default: p.is_default, payment: { type: p.payment?.type, payment_intent: idOf(p.payment?.payment_intent), charge: idOf(p.payment?.charge) } })) } : undefined,
      lines: o.lines?.data?.[0]?.period ? { data: [{ period: o.lines.data[0].period }] } : undefined,
      parent: sid ? { subscription_details: { subscription: sid, metadata: meta(o.parent?.subscription_details?.metadata || o.subscription_details?.metadata) } } : undefined,
      cancel_at_period_end: o.cancel_at_period_end, current_period_end: o.current_period_end, ended_at: o.ended_at,
      items: o.items?.data?.[0]?.current_period_end ? { data: [{ current_period_end: o.items.data[0].current_period_end }] } : undefined,
      metadata: o.object === "subscription" ? meta(o.metadata) : undefined,
    };
    return JSON.parse(JSON.stringify({ id: event.id, type: event.type, account: event.account || null, created: event.created || null, livemode: event.livemode, data: { object } }));
  }

  /**
   * C11: a subscription event for a subscription we do not know yet. Stripe often sends invoice.paid (and
   * customer.subscription.*) before checkout.session.completed creates our PaySubscription. When the event is ours
   * (our metadata, from the connected account that owns that sub-account) it is parked on its PayWebhookEvent receipt
   * and applied as soon as the subscription exists (applyCheckoutSession, or the daily sweep). Anything else is ignored
   * as before (a connected Stripe account also has subscriptions that are not ours).
   */
  async function parkEvent(event, sid) {
    const meta = nirantarMeta(event.data?.object || {});
    if (!sid || !meta?.account_id || !event.account) return { ignored: "unknown subscription" };
    const settings = await getSettings(meta.account_id);
    if (settings.stripe?.account_id !== event.account) return { ignored: "unknown subscription" };
    await db.collection("PayWebhookEvent").doc(event.id).set({ pending: true, pending_subscription: sid, parked_at: iso(clock()), event: slimEvent(event) }, { merge: true });
    // The checkout may have created the subscription in the meantime: then this is applied right away.
    if (await findSubscription(sid, event.account)) await replayParked(sid);
    return { pending: true, waiting_for: sid };
  }

  /** Applies the events parked for a Stripe subscription, oldest first, each once. */
  async function replayParked(sid) {
    const snap = await db.collection("PayWebhookEvent").where("pending_subscription", "==", sid).limit(50).get();
    const parked = snap.docs.map((d) => ({ id: d.id, ...d.data() })).filter((e) => e.pending && e.event)
      .sort((a, b) => (Number(a.event.created) || 0) - (Number(b.event.created) || 0));
    const out = [];
    for (const e of parked) {
      const ref = db.collection("PayWebhookEvent").doc(e.id);
      const claimed = await db.runTransaction(async (tx) => {
        const s = await tx.get(ref);
        if (!s.exists || !s.data().pending) return false;
        tx.update(ref, { pending: false, replay_started_at: iso(clock()) });
        return true;
      });
      if (!claimed) continue;
      let r;
      try {
        r = await processStripeEvent(e.event);
      } catch (err) {
        await ref.update({ pending: true, last_error: String(err.message || err).slice(0, 300) }).catch(() => {});
        throw err;
      }
      if (r?.pending) continue; // parked itself again
      await ref.update({ event: null, replayed_at: iso(clock()) });
      out.push({ event: e.id, type: e.event.type, result: r });
    }
    return out;
  }

  /** Daily sweep of parked events: apply those whose subscription exists now, drop those older than a week. */
  async function runParkedSweep(nowMs, opts = {}) {
    let replayed = 0;
    let expired = 0;
    const page = await pageThrough(db.collection("PayWebhookEvent").where("pending", "==", true), opts, async (d) => {
      const e = d.data();
      if (e.pending_subscription && e.event?.account && (await findSubscription(e.pending_subscription, e.event.account))) {
        replayed += (await replayParked(e.pending_subscription)).length;
        return;
      }
      if (!(Date.parse(e.parked_at || "") + PARKED_EVENT_TTL_MS < nowMs)) return;
      await db.collection("PayWebhookEvent").doc(d.id).update({ pending: false, event: null, expired_at: iso(nowMs) });
      console.warn(`[payments] parked Stripe event ${d.id} (${e.event?.type || "?"}) expired: subscription ${e.pending_subscription} never appeared`);
      expired++;
    });
    return { results: { replayed, expired }, ...page };
  }

  async function processStripeEvent(event) {
    const obj = event.data?.object || {};
    const acct = event.account || null;
    switch (event.type) {
      case "checkout.session.completed":
      case "checkout.session.async_payment_succeeded":
        return applyCheckoutSession(obj, acct);
      case "invoice.paid":
      case "invoice.payment_succeeded":
      case "invoice.payment_failed": {
        const sid = invoiceSubscriptionId(obj);
        const sub = await findSubscription(sid, acct);
        if (!sub) return parkEvent(event, sid);
        const failed = event.type === "invoice.payment_failed";
        if (!failed && obj.billing_reason === "subscription_create") {
          // Checkout recorded the first payment without a payment intent (Stripe doesn't give one for subscription
          // sessions). Fill in the ids from this invoice so that payment can be refunded and its refunds synced.
          const firstId = sub.first_transaction_id;
          const refs = await invoicePaymentRefs(obj, acct);
          if (firstId && (refs.paymentIntent || refs.chargeId)) {
            await col("transaction").doc(firstId).set({ ...(refs.paymentIntent ? { provider_payment_intent: refs.paymentIntent } : {}), ...(refs.chargeId ? { provider_charge_id: refs.chargeId } : {}) }, { merge: true });
          }
          return { ok: true, skipped: "first payment recorded by checkout" };
        }
        const refs = failed ? { paymentIntent: null, chargeId: null } : await invoicePaymentRefs(obj, acct);
        const txId = `stripe_${obj.id}${failed ? `_f${obj.attempt_count || 1}` : ""}`;
        const line = obj.lines?.data?.[0]?.period;
        const end = line?.end ? iso(line.end * 1000) : sub.current_period_end;
        const livemode = typeof event.livemode === "boolean" ? event.livemode : typeof obj.livemode === "boolean" ? obj.livemode : null;
        // The renewal record and the subscription change commit together: invoice.paid and invoice.payment_succeeded
        // (both sent for one invoice), or a retry, record it and advance the subscription once.
        const txRef = col("transaction").doc(txId);
        const subRef = col("subscription").doc(sub.id);
        const applied = await db.runTransaction(async (tx) => {
          const [have, cur] = [await tx.get(txRef), await tx.get(subRef)];
          if (have.exists || !cur.exists) return false;
          const s = cur.data();
          tx.set(txRef, {
            account_id: sub.account_id, source: "subscription", source_id: sub.id, description: `${sub.product_name} - renewal`, customer_name: sub.customer_name, customer_email: sub.customer_email || "",
            contact_id: sub.contact_id || null, amount_cents: Number(failed ? obj.amount_due : obj.amount_paid) || 0, currency: String(obj.currency || sub.currency || "usd").toLowerCase(),
            method: "Stripe", mode: "stripe", ...(livemode === null ? {} : { livemode }), status: failed ? "failed" : "succeeded",
            provider_payment_intent: refs.paymentIntent, provider_charge_id: refs.chargeId, stripe_invoice_id: obj.id || null,
            failure_message: failed ? "Stripe could not charge the saved card." : null, created_at: iso(clock()),
          });
          tx.update(subRef, failed
            ? { status: "past_due", past_due_since: s.past_due_since || iso(clock()), retry_count: obj.attempt_count || (s.retry_count || 0) + 1, last_failure: "Payment failed", next_retry_at: obj.next_payment_attempt ? iso(obj.next_payment_attempt * 1000) : null }
            : { status: "active", cycles: (s.cycles || 0) + 1, current_period_start: line?.start ? iso(line.start * 1000) : s.current_period_start || null, current_period_end: end || null, next_billing_at: end || null, retry_count: 0, next_retry_at: null, last_failure: null, last_payment_at: iso(clock()) });
          return true;
        });
        return applied ? { ok: true } : { ok: true, duplicate: true };
      }
      case "invoice_payment.paid": {
        // Basil: the payment of an invoice is its own object. Fills in a renewal recorded before Stripe could tell us.
        const invId = idOf(obj.invoice);
        const refs = { paymentIntent: idOf(obj.payment?.payment_intent), chargeId: idOf(obj.payment?.charge) };
        if (!invId || !(refs.paymentIntent || refs.chargeId)) return { ignored: "no payment" };
        const ref = col("transaction").doc(`stripe_${invId}`);
        const snap = await ref.get();
        if (!snap.exists) return { ignored: "unknown invoice" };
        const tx = snap.data();
        const settings = await getSettings(tx.account_id);
        if (settings.stripe?.account_id !== acct) return { ignored: "account mismatch" };
        if (tx.provider_payment_intent || tx.provider_charge_id) return { ok: true, unchanged: true };
        await ref.update({ provider_payment_intent: refs.paymentIntent, provider_charge_id: refs.chargeId });
        return { ok: true };
      }
      case "customer.subscription.updated":
      case "customer.subscription.deleted": {
        const sub = await findSubscription(obj.id, acct);
        if (!sub) return parkEvent(event, obj.id);
        // Stripe does not deliver in order: an "updated" older than the last change applied must not undo it
        // (e.g. bring back a subscription that was canceled since).
        const created = Number(event.created) || 0;
        const lastAt = Number(sub.stripe_event_at) || 0;
        if (event.type === "customer.subscription.updated" && created && lastAt > created) return { ignored: "stale event" };
        const map = { active: "active", trialing: "trialing", past_due: "past_due", unpaid: "unpaid", canceled: "canceled", incomplete_expired: "canceled", incomplete: "incomplete", paused: "paused" };
        const end = obj.items?.data?.[0]?.current_period_end || obj.current_period_end;
        const status = event.type === "customer.subscription.deleted" ? "canceled" : map[obj.status] || sub.status;
        const patch = {
          status, cancel_at_period_end: Boolean(obj.cancel_at_period_end), stripe_event_at: Math.max(created, lastAt),
          ...(end ? { current_period_end: iso(end * 1000), next_billing_at: iso(end * 1000) } : {}),
          ...(status === "canceled" ? { canceled_at: sub.canceled_at || iso(clock()), ended_at: obj.ended_at ? iso(obj.ended_at * 1000) : iso(clock()) } : {}),
        };
        await col("subscription").doc(sub.id).update(patch);
        await subscriptionWritten(sub.id, sub, { ...strip(sub), ...patch });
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
        await col("transaction").doc(tx.id).update({ status, refunded_cents: refunded, refunded_at: iso(clock()) });
        await invoiceRefunded(tx, status, tx.account_id);
        await creditForRefund(tx, refunded - Number(tx.refunded_cents || 0), refunded, "Refund");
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
        let updated = 0;
        for (const d of snap.docs) {
          // Re-read in a transaction and write only the Stripe fields (P5-1: never a stale copy of the whole settings
          // document, which also holds the invoice counter). Skipped if the sub-account reconnected another account.
          const ref = settingsRef(d.id);
          const stripeState = await db.runTransaction(async (tx) => {
            const cur = await tx.get(ref);
            const s = cur.exists ? cur.data() : null;
            if (!s || s.stripe_account_id !== id) return null;
            const next = event.type === "account.updated"
              ? { ...s.stripe, charges_enabled: Boolean(obj.charges_enabled), payouts_enabled: Boolean(obj.payouts_enabled), business_name: obj.business_profile?.name || s.stripe?.business_name || "" }
              : { connected: false, disconnected_at: iso(clock()), previous_account_id: id };
            tx.update(ref, { stripe: next, stripe_account_id: event.type === "account.updated" ? id : null, updated_at: iso(clock()) });
            return next;
          });
          if (!stripeState) continue;
          await mirrorConnection(d.id, stripeState);
          updated++;
        }
        return { ok: true, updated };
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
    // Only this field: a copy of the whole SubAccount would undo whatever else changed on it meanwhile.
    await ref.update({
      stripe_connect: st?.connected
        ? { connected: true, account_id: st.account_id, livemode: Boolean(st.livemode), charges_enabled: Boolean(st.charges_enabled), payouts_enabled: Boolean(st.payouts_enabled), connected_at: st.connected_at || iso(clock()) }
        : { connected: false },
    });
  }

  /** B14: going live (or leaving live) switches the simulated test-mode connection off, so nothing falls back to it. */
  async function endMockConnection(accountId) {
    if (!billing?.disconnectStripe) return;
    if (await mockConnection(accountId)) await billing.disconnectStripe(billing.subKey(accountId));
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
    await endMockConnection(st.account_id);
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
      // No silent fall back to test mode after a live disconnect (B14): it stays off until turned on again.
      await endMockConnection(accountId);
      return { ok: true };
    }
    if (billing?.disconnectStripe) await billing.disconnectStripe(billing.subKey(accountId));
    return { ok: true };
  }

  /** Test mode (simulated connection). Never while live Stripe can be connected, or while the account is live. */
  async function mockConnect(accountId) {
    if (stripe?.connectReady) throw pre("Stripe is configured on this server. Use Connect with Stripe instead of test mode.");
    const s = await getSettings(accountId);
    if (s.stripe?.connected && s.stripe.account_id) throw pre("This account takes live payments through Stripe. Disconnect Stripe before using test mode.");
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
      await col("link").doc(link.id).update({ contact_id: c.id, source: "text_to_pay" });
      return { ok: true, type: "link", id: link.id, url: publicUrl("link", link.public_token), amount_cents: link.total_cents, token: link.public_token };
    }
    const inv = await save("invoice", accountId, {
      customer_name: name, customer_email: String(contact.email || "").toLowerCase(), customer_phone: contact.phone || "", contact_id: c.id,
      title, items: [item], tax_rate_id: settings.default_tax_rate_id || null,
      issue_date: today(), due_date: addDays(today(), termsDays(settings)),
    });
    // Marked sent (issued: a GST invoice takes its number now, in the same transaction).
    const invRef = col("invoice").doc(inv.id);
    const number = await db.runTransaction(async (tx) => {
      const snap = await tx.get(invRef);
      const cur = snap.data();
      const issued = await issueNumber(tx, accountId, cur);
      tx.update(invRef, { ...(issued?.fields || {}), source: "text_to_pay", status: "sent", sent_at: iso(clock()) });
      issued?.commit();
      return issued?.fields.number || cur.number;
    });
    let delivery = null;
    // already marked sent above, so this is a (first) delivery: "resend", not "send" (which never sends a sent invoice twice)
    if (send && (send.email || send.sms)) delivery = (await invoiceAction(accountId, inv.id, "resend", { channels: send })).delivery;
    return { ok: true, type: "invoice", id: inv.id, number, url: publicUrl("invoice", inv.public_token), amount_cents: inv.total_cents, token: inv.public_token, delivery };
  }

  // ------------------------------------------------------------- PDF data ----
  async function documentForPdf(type, doc) {
    const settings = await getSettings(doc.account_id);
    return { type, doc, business: await businessFor(doc.account_id, settings), footer: settings.invoice_footer || "" };
  }
  async function pdfDataOwned(accountId, type, id) {
    if (!["invoice", "estimate", "credit_note"].includes(type)) throw bad("Only invoices, estimates and credit notes have a PDF.");
    return documentForPdf(type, await getOwned(type, accountId, id));
  }
  async function pdfDataPublic(type, tokenValue) {
    if (!["invoice", "estimate"].includes(type)) throw bad("Only invoices and estimates have a PDF.");
    return documentForPdf(type, await findByToken(type, tokenValue));
  }

  // ---------------------------------------------------------------- GSTR-1 ----
  /** Every document of a collection for one account (paged in id order: no 1,000 cap). */
  async function allOf(type, accountId) {
    const out = [];
    await pageThrough(col(type).where("account_id", "==", accountId), { pageSize: 500 }, async (d) => { out.push({ id: d.id, ...d.data() }); });
    return out;
  }

  /**
   * GSTR-1-style CSVs (B2B, B2CL, B2CS, CDNR, CDNUR, EXP, HSN, documents issued) of this account's GST invoices and
   * credit notes dated `from`..`to` (YYYY-MM-DD, at most ~13 months). Test-mode documents are left out.
   * Returns { files, summary, warnings, filename }.
   */
  async function gstr1Export(accountId, { from, to }) {
    let range;
    try { range = gst.cleanRange(from, to); } catch (err) { throw bad(err.message); }
    const [invoices, notes] = await Promise.all([allOf("invoice", accountId), allOf("credit_note", accountId)]);
    const docs = [
      ...invoices.filter((i) => i.gst && i.number && i.number !== "RECURRING" && !["draft", "recurring"].includes(i.status) && !i.paid_test_mode)
        .map((i) => ({ kind: "invoice", number: i.number, date: i.issue_date, currency: i.currency, total_minor: i.total_cents, gst: i.gst })),
      ...notes.filter((n) => n.gst && !n.test_mode)
        .map((n) => ({ kind: "credit_note", number: n.number, date: n.date, currency: n.currency, total_minor: n.total_cents, gst: n.gst, invoice_number: n.invoice_number, invoice_date: n.invoice_date, invoice_total_minor: n.invoice_total_minor })),
    ];
    const out = gst.gstr1({ docs, ...range });
    const settings = await getSettings(accountId);
    return { ...out, seller_gstin: settings.gst?.gstin || "", filename: `GSTR1_${settings.gst?.gstin || accountId}_${range.from}_${range.to}.zip` };
  }

  const TICK_STEPS = ["recurring", "reminders", "renewals", "expired_estimates", "parked_webhooks"];

  /**
   * The daily job (B7): recurring invoices, reminders, test-mode renewals, estimate expiry, parked Stripe events. Each
   * step pages through ALL its documents in id order (no cap) and stops at its share of the time left before
   * `deadline` (wall clock ms); `cursor` ({ <step>: where it stopped }) resumes each step where the last run stopped.
   * Every step runs on every call, so one long step never starves the others. Returns per-step results, `errors`,
   * `complete` and the `cursor` to store (null when everything was covered).
   */
  async function tick(nowMs = clock(), { deadline = Infinity, cursor = null, pageSize = TICK_PAGE } = {}) {
    const out = { recurring: [], reminders: [], renewals: [], expired_estimates: 0, parked_webhooks: { replayed: 0, expired: 0 }, errors: [], complete: true, cursor: {} };
    const runners = { recurring: runRecurring, reminders: runReminders, renewals: runRenewals, expired_estimates: runEstimateExpiry, parked_webhooks: runParkedSweep };
    for (let i = 0; i < TICK_STEPS.length; i++) {
      const name = TICK_STEPS[i];
      const stepDeadline = deadline === Infinity ? Infinity : wallClock() + Math.max(deadline - wallClock(), 0) / (TICK_STEPS.length - i);
      const errors = [];
      try {
        const r = await runners[name](nowMs, { after: cursor?.[name] ?? null, deadline: stepDeadline, pageSize, errors });
        out[name] = r.results;
        if (!r.complete) { out.complete = false; out.cursor[name] = r.cursor; }
      } catch (err) {
        errors.push(err.message);
        out.complete = false;
        out.cursor[name] = cursor?.[name] ?? null;
      }
      out.errors.push(...errors.map((e) => `${name}: ${e}`));
    }
    if (out.complete) out.cursor = null;
    return out;
  }

  /**
   * The scheduled entry point: runs `tick` from the cursor stored in BillingConfig/payments_tick_state and stores where
   * it stopped, so the next run (the next day) picks up the rest. Nothing beyond a page or a time limit is skipped.
   */
  async function scheduledTick({ budgetMs = 8 * 60 * 1000, nowMs = clock() } = {}) {
    const stateRef = db.collection("BillingConfig").doc("payments_tick_state");
    const started = wallClock();
    const state = (await stateRef.get()).data() || {};
    const out = await tick(nowMs, { deadline: started + budgetMs, cursor: state.cursor || null });
    await stateRef.set({
      cursor: out.cursor, complete: out.complete, last_run_at: iso(nowMs), ms: wallClock() - started,
      counts: { recurring: out.recurring.length, reminders: out.reminders.length, renewals: out.renewals.length, expired_estimates: out.expired_estimates, parked_replayed: out.parked_webhooks.replayed, parked_expired: out.parked_webhooks.expired },
      errors: out.errors.slice(0, 20),
    });
    return out;
  }

  return {
    list, save, remove, invoiceAction, estimateAction, recordManual, refund, cancelSubscription, resumeSubscription, stats,
    getPublic, publicPay, createCheckout, confirmCheckout, estimateRespond, handleStripeEvent, applyCheckoutSession,
    getSettings, saveSettings, settingsView, connection, stripeConnectUrl, agencyConnectUrl, stripeConnectCallback, stripeDisconnect, mockConnect,
    createPaymentLinkForContact, pdfDataOwned, pdfDataPublic, generateRecurring, sendReminders, renewSubscriptions, expireEstimates, tick, scheduledTick,
    issueCreditNote, gstr1Export,
  };
}

module.exports = { createPaymentsService, addInterval, nthPeriod, computeTotals, couponProblem, reminderDue, monthlyValue, documentEmail, invoiceDue, CURRENCIES };
