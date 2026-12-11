/**
 * Payments module on PostgreSQL (602_payments.sql): the port of functions/src/billing/payments.js without Stripe and
 * without the mock card provider. Same documents (field names), same rules: totals, coupons, GST, numbering (a gap-free
 * per-account counter, GST invoices numbered when issued, <prefix>/<FY>/<seq>), invoices / estimates / payment links /
 * products / coupons / subscriptions / credit notes, offline payments, refunds, reminders, recurring invoices, the
 * public page. Money arrives through a PaymentProvider (providers.js): "manual" records it by hand; "razorpay" (off
 * unless configured) takes it online and its webhook settles invoices through settleInvoice().
 *
 * Workflow events come from the outbox rows of pay_invoices / pay_transactions / pay_subscriptions (invoice_sent,
 * invoice_paid, payment_received, payment_refunded, subscription_created, subscription_cancelled) and from the overdue
 * sweep (sweeps.js, invoice_overdue through crm_workflow_event()).
 */
import { randomBytes } from "node:crypto";
import { withTx } from "../db/tx.js";
import { newId } from "../lib/ids.js";
import { parseContactInput } from "../lib/contactModel.js";
import { insertContact } from "../repo/contacts.js";
import { gst, documentPdf, BillingError } from "../billing/core.js";
import {
  DAY, CURRENCIES, INTERVALS, EMAIL_RE, SETTLED, inIndia, invoiceOwed, invoiceDue, addInterval, nthPeriod, monthlyValue,
  computeTotals, gstTotals, docTotals, couponProblem, reminderDue, money, documentEmail, payOfflineNote,
} from "./model.js";

const bad = (m) => new BillingError("invalid-argument", m);
const pre = (m) => new BillingError("failed-precondition", m);
const DEFAULT_TERMS_DAYS = 7;
const SEND_LOCK_MS = 2 * 60 * 1000;

export const TABLE = {
  product: "pay_products", invoice: "pay_invoices", estimate: "pay_estimates", link: "pay_links", transaction: "pay_transactions",
  subscription: "pay_subscriptions", coupon: "pay_coupons", credit_note: "pay_credit_notes",
};

export const DEFAULT_SETTINGS = {
  tax_rates: [], default_tax_rate_id: null, invoice_prefix: "INV", estimate_prefix: "EST", next_invoice_number: 1001, next_estimate_number: 1001,
  payment_terms_days: 14, invoice_footer: "",
  reminders: { enabled: true, offsets: [-3, 1, 7, 14], channels: { email: true, sms: false } },
  receipts: { enabled: true }, subscriptions: { retry_days: [1, 3, 5, 7], final_action: "cancel" },
  business: { name: "", email: "", phone: "", address: "" }, credit_note_prefix: "CN", next_credit_note_number: 1001, gst: null, provider: "manual",
};

const str = (v, n = 200) => String(v ?? "").trim().slice(0, n);
const token = () => randomBytes(12).toString("hex");
const iso = (ms) => new Date(ms).toISOString();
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
const addDays = (ymd, days) => iso(Date.parse(`${ymd}T00:00:00Z`) + days * DAY).slice(0, 10);
const termsDays = (s) => {
  const d = Math.round(Number(s?.payment_terms_days));
  return Number.isFinite(d) && d >= 0 && d <= 365 ? d : DEFAULT_TERMS_DAYS;
};
const paymentIds = (inv) => (Array.isArray(inv.payment_transaction_ids) ? inv.payment_transaction_ids : inv.transaction_id ? [inv.transaction_id] : []);

/* ---- rows ------------------------------------------------------------------------------------------------------ */

export const fromRow = (r) => (r ? { ...(r.doc || {}), id: r.id } : null);

/** The column copies of a document (602_payments.sql). */
function columnsOf(type, doc) {
  switch (type) {
    case "product": return { status: doc.is_active === false ? "inactive" : "active" };
    case "invoice": return {
      status: doc.status || "draft", number: doc.number ?? null, public_token: doc.public_token ?? null, contact_id: doc.contact_id ?? null, due_date: doc.due_date ?? null,
      recurring_next_at: doc.status === "recurring" && doc.recurring_active && doc.recurring_next_at ? doc.recurring_next_at : null, total_cents: Math.round(Number(doc.total_cents) || 0),
    };
    case "estimate": return { status: doc.status || "draft", number: doc.number ?? null, public_token: doc.public_token ?? null, contact_id: doc.contact_id ?? null };
    case "link": return { status: doc.is_active === false ? "inactive" : "active", public_token: doc.public_token ?? null };
    case "transaction": return { status: doc.status || "succeeded", contact_id: doc.contact_id ?? null, amount_cents: Math.round(Number(doc.amount_cents) || 0) };
    case "subscription": return { status: doc.status || "active", contact_id: doc.contact_id ?? null, next_billing_at: doc.next_billing_at ?? null };
    case "coupon": return { code: doc.code };
    case "credit_note": return { invoice_id: doc.invoice_id ?? null, number: doc.number ?? null };
    default: throw bad("Unknown resource.");
  }
}

/** Upserts a whole document. -> the document with its id. */
export async function writeDoc(db, type, id, doc) {
  const { id: _i, ...rest } = doc;
  const cols = columnsOf(type, rest);
  const names = Object.keys(cols);
  const vals = names.map((k) => cols[k]);
  const created = rest.created_at && !Number.isNaN(Date.parse(rest.created_at)) ? rest.created_at : new Date().toISOString();
  await db.query(
    `INSERT INTO ${TABLE[type]} (id, sub_account_id, ${names.join(", ")}, doc, created_at, updated_at)
     VALUES ($1, $2, ${names.map((_, i) => `$${i + 3}`).join(", ")}, $${names.length + 3}, $${names.length + 4}, now())
     ON CONFLICT (id) DO UPDATE SET ${names.map((n) => `${n} = EXCLUDED.${n}`).join(", ")}, doc = EXCLUDED.doc, updated_at = now()`,
    [id, rest.account_id, ...vals, rest, created],
  );
  return { id, ...rest };
}

async function getDoc(db, type, id, { forUpdate = false } = {}) {
  const { rows } = await db.query(`SELECT id, doc FROM ${TABLE[type]} WHERE id = $1${forUpdate ? " FOR UPDATE" : ""}`, [String(id)]);
  return fromRow(rows[0]);
}

/* ---- "only assigned data" (Users.restrict_assigned_data) --- */
const ownContact = (t) => `${t}.contact_id`;
const invoiceContact = (t, idSql) => `(SELECT i.contact_id FROM pay_invoices i WHERE i.id = ${idSql} AND i.sub_account_id = ${t}.sub_account_id)`;
/** The kinds that belong to a customer -> the SQL of that contact's id. Products, links and coupons belong to nobody. */
const OF_A_CUSTOMER = {
  invoice: ownContact,
  estimate: ownContact,
  subscription: ownContact,
  transaction: (t) => `coalesce(${t}.contact_id, CASE WHEN ${t}.doc->>'source' = 'invoice' THEN ${invoiceContact(t, `${t}.doc->>'source_id'`)} END)`,
  credit_note: (t) => `coalesce(${t}.doc->>'contact_id', ${invoiceContact(t, `${t}.invoice_id`)})`,
};
const assignedSql = (contactSql, t, n) => `EXISTS (SELECT 1 FROM contacts c WHERE c.sub_account_id = ${t}.sub_account_id AND c.id = ${contactSql} AND c.assigned_to = $${n} AND c.deleted_at IS NULL)`;
/** Reports: payments of contacts assigned to $n only. */
export const assignedTransactionsSql = (n) => assignedSql(OF_A_CUSTOMER.transaction("pay_transactions"), "pay_transactions", n);

/* ---- the service ------------------------------------------------------------------------------------------------ */

/**
 * deps: pool, providers (providers.createProviders()), notify { email({ accountId, to, subject, html, text, replyTo, senderName }),
 * sms({ accountId, to, message, contactId }) } (either may be missing: delivery then says so), appUrl (the web app origin
 * for /pay/... links), clock, actor (outbox actor of the writes), onlyUid (a person limited to their assigned data: only
 * the payments of contacts assigned to them; everything else reads as not found).
 */
export function createPaymentsService({ pool, providers, notify = {}, appUrl = "", storePdf = null, clock = () => Date.now(), actor = { type: "system", id: "payments" }, onlyUid = null }) {
  const tx = (fn) => withTx(pool, actor, fn);
  const today = () => iso(clock()).slice(0, 10);
  const base = () => String(appUrl || "").replace(/\/+$/, "");
  const publicUrl = (type, tok) => `${base()}/pay/${type}/${tok}`;

  /* ---- settings ---- */
  async function getSettings(accountId, db = pool) {
    const { rows } = await db.query("SELECT doc FROM pay_settings WHERE sub_account_id = $1", [accountId]);
    const d = rows[0]?.doc || {};
    let currency = CURRENCIES.includes(String(d.currency || "").toLowerCase()) ? String(d.currency).toLowerCase() : null;
    if (!currency) {
      const sa = (await db.query("SELECT country, timezone FROM sub_accounts WHERE id = $1", [accountId])).rows[0];
      currency = sa && inIndia(sa) ? "inr" : "usd";
    }
    return {
      ...DEFAULT_SETTINGS, ...d, currency,
      reminders: { ...DEFAULT_SETTINGS.reminders, ...(d.reminders || {}), channels: { ...DEFAULT_SETTINGS.reminders.channels, ...(d.reminders?.channels || {}) } },
      receipts: { ...DEFAULT_SETTINGS.receipts, ...(d.receipts || {}) },
      subscriptions: { ...DEFAULT_SETTINGS.subscriptions, ...(d.subscriptions || {}) },
      business: { ...DEFAULT_SETTINGS.business, ...(d.business || {}) },
      tax_rates: Array.isArray(d.tax_rates) ? d.tax_rates : [],
    };
  }
  const gstSeller = (s) => (s?.gst?.enabled && gst.isGstSeller(s.gst) ? s.gst : null);
  const settingsView = (s) => { const { stripe: _s, ...rest } = s; return { ...rest, stripe: null, provider: rest.provider || "manual" }; };

  async function writeSettings(accountId, patch, db = pool) {
    const { rows } = await db.query(
      `INSERT INTO pay_settings (sub_account_id, doc) VALUES ($1, $2) ON CONFLICT (sub_account_id) DO UPDATE SET doc = pay_settings.doc || EXCLUDED.doc, updated_at = now() RETURNING doc`,
      [accountId, { ...patch, account_id: accountId, updated_at: iso(clock()) }],
    );
    return rows[0].doc;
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
        return { id: /^[a-z0-9_-]{4,40}$/i.test(String(r.id || "")) ? String(r.id) : `tax_${randomBytes(4).toString("hex")}`, name, percent: Math.round(percent * 1000) / 1000 };
      });
      const def = input.default_tax_rate_id ?? cur.default_tax_rate_id;
      patch.default_tax_rate_id = patch.tax_rates.some((r) => r.id === def) ? def : null;
    } else if (input.default_tax_rate_id !== undefined) {
      patch.default_tax_rate_id = cur.tax_rates.some((r) => r.id === input.default_tax_rate_id) ? input.default_tax_rate_id : null;
    }
    if (input.reminders !== undefined) {
      const r = input.reminders || {};
      const offsets = (Array.isArray(r.offsets) ? r.offsets : String(r.offsets || "").split(",")).map((x) => Math.round(Number(String(x).trim()))).filter((x) => Number.isFinite(x) && x >= -60 && x <= 180);
      patch.reminders = { enabled: r.enabled !== false, offsets: [...new Set(offsets)].sort((a, b) => a - b).slice(0, 8), channels: { email: r.channels?.email !== false, sms: Boolean(r.channels?.sms) } };
    }
    if (input.receipts !== undefined) patch.receipts = { enabled: input.receipts?.enabled !== false };
    if (input.subscriptions !== undefined) {
      const sct = input.subscriptions || {};
      const retry = (Array.isArray(sct.retry_days) ? sct.retry_days : String(sct.retry_days || "").split(",")).map((x) => Math.round(Number(String(x).trim()))).filter((x) => x >= 1 && x <= 30).slice(0, 6);
      patch.subscriptions = { retry_days: retry.length ? retry : DEFAULT_SETTINGS.subscriptions.retry_days, final_action: sct.final_action === "unpaid" ? "unpaid" : "cancel" };
    }
    if (input.business !== undefined) {
      const b = input.business || {};
      const email = str(b.email, 200).toLowerCase();
      if (email && !EMAIL_RE.test(email)) throw bad("Business email is invalid.");
      patch.business = { name: str(b.name, 120), email, phone: str(b.phone, 40), address: str(b.address, 300) };
    }
    for (const [k, d] of [["invoice_prefix", "INV"], ["estimate_prefix", "EST"], ["credit_note_prefix", "CN"]]) {
      if (input[k] !== undefined) patch[k] = str(input[k], 8).toUpperCase().replace(/[^A-Z0-9-]/g, "") || d;
    }
    if (input.currency !== undefined) {
      const c = String(input.currency || "").toLowerCase();
      if (!CURRENCIES.includes(c)) throw bad(`Pick one of ${CURRENCIES.map((x) => x.toUpperCase()).join(", ")}.`);
      patch.currency = c;
    }
    if (input.provider !== undefined) {
      const p = String(input.provider || "manual");
      if (!["manual", "razorpay"].includes(p)) throw bad("Unknown payment provider.");
      if (p === "razorpay" && !providers.razorpay.configured) throw pre(`Razorpay is not connected on this server yet (${providers.razorpay.problem || "not configured"}).`);
      patch.provider = p;
    }
    if (input.gst !== undefined) {
      const g = input.gst || {};
      if (!g.enabled) patch.gst = { ...(cur.gst || {}), enabled: false };
      else {
        try {
          const profile = gst.cleanSellerProfile({ ...g, invoice_prefix: undefined, credit_note_prefix: undefined, default_sac: g.default_sac ?? "" });
          gst.cleanPrefix(patch.invoice_prefix ?? cur.invoice_prefix, "INV");
          gst.cleanPrefix(patch.credit_note_prefix ?? cur.credit_note_prefix, "CN");
          const { invoice_prefix: _ip, credit_note_prefix: _cp, ...rest } = profile;
          patch.gst = { enabled: true, ...rest, enabled_at: cur.gst?.enabled ? cur.gst.enabled_at || iso(clock()) : iso(clock()) };
        } catch (err) { throw bad(err.message); }
      }
    }
    if ((patch.invoice_prefix ?? cur.invoice_prefix) === (patch.credit_note_prefix ?? cur.credit_note_prefix)) throw bad("Invoices and credit notes need different number prefixes.");
    if (input.payment_terms_days !== undefined) {
      const d = Math.round(Number(input.payment_terms_days));
      if (!(d >= 0 && d <= 365)) throw bad("Payment terms must be 0 to 365 days.");
      patch.payment_terms_days = d;
    }
    if (input.invoice_footer !== undefined) patch.invoice_footer = str(input.invoice_footer, 500);
    await writeSettings(accountId, patch);
    return { ok: true, settings: settingsView(await getSettings(accountId)) };
  }

  /* ---- numbering ---- */
  /** Next number of a per-account series in `db` (a transaction): INV-1001, or <prefix>/<FY>/<seq> for GST. Unique per account. */
  async function reserveNumber(db, accountId, kind, { gstDate = null } = {}) {
    const s = await getSettings(accountId, db);
    const [pfField, pfDefault] = { estimate: ["estimate_prefix", "EST"], invoice: ["invoice_prefix", "INV"], credit_note: ["credit_note_prefix", "CN"] }[kind];
    const prefix = s[pfField] || pfDefault;
    let series;
    let start;
    let format;
    if (gstDate) {
      const fy = gst.financialYear(gstDate);
      series = `gst:${kind}:${fy.start}`;
      start = Math.max(Math.round(Number(s[`gst_seq_${kind}_${fy.start}`])) || 1, 1);
      format = (x) => gst.formatDocNumber(prefix, fy.short, x);
    } else {
      series = kind;
      start = Math.max(Math.round(Number(s[`next_${kind}_number`])) || 1001, 1);
      format = (x) => `${prefix}-${x}`;
    }
    for (let tries = 0; tries < 25; tries++) {
      const { rows } = await db.query(
        `INSERT INTO pay_number_series (sub_account_id, series, next) VALUES ($1, $2, $3::bigint + 1)
         ON CONFLICT (sub_account_id, series) DO UPDATE SET next = pay_number_series.next + 1, updated_at = now() RETURNING next - 1 AS n`,
        [accountId, series, start],
      );
      let number;
      try { number = format(Number(rows[0].n)); } catch (err) { throw pre(err.message); }
      const used = await db.query(`SELECT 1 FROM ${TABLE[kind]} WHERE sub_account_id = $1 AND number = $2 LIMIT 1`, [accountId, number]);
      if (!used.rows[0]) return number;
    }
    throw pre("Could not find a free document number. Check the number prefix in Settings.");
  }

  /** A GST draft is issued now: the financial year's next number and the issue date (IST). Null when it has its number. */
  async function issueNumber(db, accountId, cur) {
    if (cur.number || !cur.gst) return null;
    const day = gst.istDate(clock());
    const number = await reserveNumber(db, accountId, "invoice", { gstDate: day });
    const windowDays = cur.issue_date && cur.due_date ? Math.max(Math.round((Date.parse(`${cur.due_date}T00:00:00Z`) - Date.parse(`${cur.issue_date}T00:00:00Z`)) / DAY), 0) : 0;
    const due = cur.due_date && cur.due_date >= day ? cur.due_date : addDays(day, windowDays);
    return { number, issue_date: day, due_date: due, issued_at: iso(clock()) };
  }

  async function businessFor(accountId, settings = null) {
    const s = settings || await getSettings(accountId);
    const d = (await pool.query("SELECT name, email, phone, logo_url, city, country, data FROM sub_accounts WHERE id = $1", [accountId])).rows[0] || {};
    const x = d.data || {};
    return {
      name: s.business.name || d.name || "Business", email: s.business.email || d.email || "", phone: s.business.phone || d.phone || "",
      address: s.business.address || [x.address, d.city, x.state, x.postal_code || x.zip, d.country].filter(Boolean).join(", "), logo_url: d.logo_url || x.logo || "",
    };
  }

  /** GST is Indian: its settings are offered to a business in India, one that bills in rupees, or one already using it. */
  async function gstAvailable(accountId, settings = null) {
    const s = settings || await getSettings(accountId);
    if (s.gst?.enabled || s.currency === "inr") return true;
    const sa = (await pool.query("SELECT country, timezone FROM sub_accounts WHERE id = $1", [accountId])).rows[0];
    return Boolean(sa && inIndia(sa));
  }

  async function connection(accountId, settings = null) {
    const s = settings || await getSettings(accountId);
    const p = providers.forSettings(s);
    return { mode: p.name, connected: p.configured, server_ready: p.configured, online_checkout: Boolean(p.capabilities?.hostedCheckout), livemode: Boolean(p.live), ...providers.info(s) };
  }

  /* ---- "only assigned data" ---- */
  const scoped = (type) => Boolean(onlyUid && OF_A_CUSTOMER[type]);
  /** SQL: this row's customer is a contact assigned to `$n`. No contact on it = not theirs. */
  const mineSql = (type, n) => assignedSql(OF_A_CUSTOMER[type](TABLE[type]), TABLE[type], n);
  /** A limited person writes only for their own contacts. */
  async function assertMine(accountId, contactId, db = pool) {
    if (!onlyUid) return;
    const { rows } = await db.query("SELECT 1 FROM contacts WHERE sub_account_id = $1 AND id = $2 AND assigned_to = $3 AND deleted_at IS NULL", [accountId, String(contactId || ""), onlyUid]);
    if (!rows[0]) throw new BillingError("permission-denied", "Pick a contact that is assigned to you.");
  }

  /* ---- CRUD ---- */
  async function list(type, accountId) {
    if (!TABLE[type]) throw bad("Unknown resource.");
    const { rows } = await pool.query(`SELECT id, doc FROM ${TABLE[type]} WHERE sub_account_id = $1${scoped(type) ? ` AND ${mineSql(type, 2)}` : ""} ORDER BY created_at DESC LIMIT 1000`, scoped(type) ? [accountId, onlyUid] : [accountId]);
    return rows.map(fromRow);
  }

  async function getOwned(type, accountId, id, db = pool, opts = {}) {
    if (!TABLE[type] || !id) throw bad("Not found.");
    const d = await getDoc(db, type, id, opts);
    if (!d || d.account_id !== accountId) throw bad("Not found.");
    if (scoped(type)) {
      const { rows } = await db.query(`SELECT 1 FROM ${TABLE[type]} WHERE id = $1 AND ${mineSql(type, 2)}`, [String(id), onlyUid]);
      if (!rows[0]) throw bad("Not found.");
    }
    return d;
  }

  function cleanItems(raw) {
    if (!Array.isArray(raw) || raw.length === 0) throw bad("Add at least one item.");
    return raw.slice(0, 50).map((i) => {
      const name = str(i.name, 120);
      if (!name) throw bad("Every item needs a name.");
      const qty = Math.round(Number(i.qty || 1));
      if (!(qty >= 1 && qty <= 10000)) throw bad("Quantity is invalid.");
      const description = str(i.description, 500);
      return { name, ...(description ? { description } : {}), qty, unit_cents: cents(i.unit_cents, "Item price"), product_id: i.product_id ? String(i.product_id).slice(0, 64) : null };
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
  async function usableCoupon(accountId, code) {
    const c = str(code, 40).toUpperCase();
    if (!c) return null;
    const { rows } = await pool.query("SELECT id, doc FROM pay_coupons WHERE sub_account_id = $1 AND code = $2", [accountId, c]);
    if (!rows[0]) throw bad(`Coupon "${c}" does not exist.`);
    const coupon = fromRow(rows[0]);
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
  async function gstItems(accountId, items, seller, raw = []) {
    const out = [];
    for (let k = 0; k < items.length; k++) {
      const i = items[k];
      const r = raw[k] || {};
      const prod = i.product_id ? await getDoc(pool, "product", i.product_id).then((p) => (p?.account_id === accountId ? p : null)) : null;
      const hsn = r.hsn_sac !== undefined && r.hsn_sac !== null && r.hsn_sac !== "" ? r.hsn_sac : prod?.hsn_sac || seller.default_sac || "";
      const rate = r.gst_rate !== undefined && r.gst_rate !== null && r.gst_rate !== "" ? r.gst_rate : prod?.gst_rate ?? seller.default_gst_rate;
      try { out.push({ ...i, hsn_sac: gst.cleanHsnSac(hsn), gst_rate: gst.cleanRate(rate, seller.default_gst_rate) }); } catch (err) { throw bad(`Item "${i.name}": ${err.message}`); }
    }
    return out;
  }
  const gstBuyer = (input, name) => {
    try { return gst.cleanBuyer({ name, gstin: input.customer_gstin, state_code: input.customer_state_code, country: input.customer_country, address: input.customer_address }); } catch (err) { throw bad(err.message); }
  };
  const sellerDoc = (seller, settings) => ({ ...seller, name: settings.business.name, email: settings.business.email, phone: settings.business.phone });

  /**
   * An invoice / estimate form -> the document fields (checked, with its totals), nothing written. The one rule behind
   * save() and preview(): what the editor shows is what a save stores. -> { doc, coupon }
   */
  async function buildDocument(type, accountId, input, { settings, prev = null }) {
    const seller = gstSeller(settings);
    let items = cleanItems(input.items);
    const discount = Number(input.discount_percent || 0);
    if (!(discount >= 0 && discount <= 100)) throw bad("Discount and tax must be between 0 and 100%.");
    const contact = cleanContact(input);
    if (!contact.customer_name) throw bad("Customer name is required.");
    const coupon = input.coupon_code ? await usableCoupon(accountId, input.coupon_code) : null;
    let totals;
    let buyerFields = { customer_address: str(input.customer_address, 300) };
    if (seller) {
      items = await gstItems(accountId, items, seller, input.items);
      const buyer = gstBuyer(input, contact.customer_name);
      buyerFields = { customer_gstin: buyer.gstin, customer_state_code: buyer.state_code, customer_country: buyer.country, customer_address: buyer.address };
      totals = gstTotals(items, { seller: sellerDoc(seller, settings), buyer, discountPercent: discount, coupon });
    } else {
      const tax = resolveTax(settings, input);
      totals = { ...tax, ...computeTotals(items, { discountPercent: discount, coupon, taxPercent: tax.tax_percent }), gst: null };
    }
    const doc = { ...contact, ...buyerFields, title: str(input.title, 120) || (type === "estimate" ? "Estimate" : "Invoice"), items, discount_percent: discount, coupon_code: coupon ? coupon.code : null, coupon_id: coupon ? coupon.id : null, ...totals, notes: str(input.notes, 1000), terms: input.terms === undefined ? prev?.terms || "" : str(input.terms, 2000), currency: prev?.currency || settings.currency };
    if (type === "invoice") {
      const rec = cleanRecurring(input.recurring);
      if (!rec) {
        let issue = dateOrNull(input.issue_date, "Issue date");
        if (!issue && prev) issue = prev.issue_date || (prev.created_at ? String(prev.created_at).slice(0, 10) : null);
        doc.issue_date = issue || today();
        doc.due_date = dateOrNull(input.due_date, "Due date") || addDays(doc.issue_date, termsDays(settings));
      } else doc.due_date = dateOrNull(input.due_date, "Due date");
      if (rec && prev && !prev.recurring) throw pre("Create a new invoice to set up a recurring schedule.");
      if (rec) Object.assign(doc, { recurring: rec, recurring_active: true, recurring_next_at: `${rec.start_date}T00:00:00.000Z`, recurring_cycles: 0 });
    } else doc.expires_on = dateOrNull(input.expires_on, "Expiry date");
    return { doc, coupon };
  }

  /**
   * The editor's live preview: the customer's page of a form that is not saved (`input`), or of a stored document
   * (`id` alone). Nothing is written and no number is taken. `pdf`: the PDF instead.
   */
  async function preview(type, accountId, { input = null, id = null, pdf = false } = {}) {
    if (!["invoice", "estimate"].includes(type)) throw bad("Unknown resource.");
    const settings = await getSettings(accountId);
    const prev = id ? await getOwned(type, accountId, id) : null;
    if (!input && !prev) throw bad("Nothing to preview.");
    // A form being typed: names still to fill in do not stop the preview (save() asks for them).
    const built = input ? await buildDocument(type, accountId, { ...input, customer_name: input.customer_name || "-", items: (Array.isArray(input.items) ? input.items : []).map((i) => ({ ...i, name: str(i?.name) || "-" })) }, { settings, prev }) : null;
    let doc = { status: "draft", number: null, created_at: iso(clock()), ...(prev || {}), ...(built?.doc || {}), account_id: accountId };
    // A recurring schedule: shown as the first invoice it makes.
    if (doc.recurring) doc = { ...doc, status: "draft", number: null, issue_date: doc.recurring.start_date, due_date: addDays(doc.recurring.start_date, doc.recurring.due_in_days) };
    if (pdf) return pdfFor(type, doc, { store: false });
    const c = built?.coupon;
    return {
      view: publicView(type, doc, { business: await businessFor(accountId, settings), conn: await connection(accountId, settings) }),
      coupon: c ? { code: c.code, type: c.type, value: c.value } : null,
    };
  }

  async function save(type, accountId, input = {}, id = null) {
    const now = iso(clock());
    const settings = await getSettings(accountId);
    const seller = gstSeller(settings);
    let doc;
    if (type === "product") {
      const name = str(input.name, 120);
      if (!name) throw bad("Product name is required.");
      const interval = input.interval && input.interval !== "one_time" ? input.interval : "one_time";
      if (!["one_time", ...INTERVALS].includes(interval)) throw bad("Invalid billing interval.");
      const count = interval === "one_time" ? 1 : Math.round(Number(input.interval_count || 1));
      if (!(count >= 1 && count <= 52)) throw bad("Bill every 1 to 52 periods.");
      const trial = interval === "one_time" ? 0 : Math.round(Number(input.trial_days || 0));
      if (!(trial >= 0 && trial <= 365)) throw bad("Trial must be 0 to 365 days.");
      const prev = id ? await getOwned("product", accountId, id) : null;
      let hsn = "";
      let rate = null;
      try {
        hsn = gst.cleanHsnSac(input.hsn_sac);
        rate = input.gst_rate === undefined || input.gst_rate === null || input.gst_rate === "" ? null : gst.cleanRate(input.gst_rate);
      } catch (err) { throw bad(err.message); }
      doc = { name, description: str(input.description, 500), price_cents: cents(input.price_cents, "Price"), interval, interval_count: count, trial_days: trial, currency: prev?.currency || settings.currency, is_active: input.is_active !== false, hsn_sac: hsn, gst_rate: rate };
    } else if (type === "invoice" || type === "estimate") {
      await assertMine(accountId, input.contact_id);
      doc = (await buildDocument(type, accountId, input, { settings, prev: id ? await getOwned(type, accountId, id) : null })).doc;
    } else if (type === "link") {
      let items = cleanItems(input.items);
      const prev = id ? await getOwned("link", accountId, id) : null;
      let totals;
      if (seller) {
        items = await gstItems(accountId, items, seller, input.items);
        const buyer = { name: "", gstin: "", state_code: seller.state_code, country: "IN", address: "" };
        totals = gstTotals(items, { seller: sellerDoc(seller, settings), buyer });
      } else {
        const tax = resolveTax(settings, input);
        totals = { ...tax, ...computeTotals(items, { taxPercent: tax.tax_percent }), gst: null };
      }
      doc = { name: str(input.name, 120) || "Payment link", description: str(input.description, 500), items, ...totals, allow_coupons: input.allow_coupons !== false, collect_phone: Boolean(input.collect_phone), is_active: input.is_active !== false, currency: prev?.currency || settings.currency };
    } else if (type === "coupon") {
      const code = str(input.code, 30).toUpperCase();
      if (!/^[A-Z0-9_-]{3,30}$/.test(code)) throw bad("Coupon code must be 3 to 30 letters, numbers, - or _.");
      const ctype = input.type === "amount" ? "amount" : "percent";
      const value = ctype === "percent" ? Number(input.value) : cents(input.value, "Discount amount");
      if (ctype === "percent" && !(value > 0 && value <= 100)) throw bad("Percent off must be between 1 and 100.");
      if (ctype === "amount" && !(value > 0)) throw bad("Amount off must be more than zero.");
      const maxUses = Math.round(Number(input.max_uses || 0));
      if (!(maxUses >= 0 && maxUses <= 1000000)) throw bad("Max uses is invalid.");
      const dup = await pool.query("SELECT id FROM pay_coupons WHERE sub_account_id = $1 AND code = $2", [accountId, code]);
      if (dup.rows.some((r) => r.id !== id)) throw bad(`A coupon with code ${code} already exists.`);
      doc = { code, name: str(input.name, 80) || code, type: ctype, value, expires_on: dateOrNull(input.expires_on, "Expiry date"), max_uses: maxUses, is_active: input.is_active !== false };
    } else throw bad("This resource cannot be edited.");

    if (id) {
      const notEditable = (cur) => {
        if (type === "invoice" && ["void", ...SETTLED].includes(cur.status)) return pre("A paid, partially paid or void invoice cannot be edited.");
        if (type === "invoice" && cur.gst && cur.number) return pre("This tax invoice has been issued, so it cannot be changed. Issue a credit note for it and create a new invoice instead.");
        if (type === "estimate" && ["accepted", "invoiced", "void"].includes(cur.status)) return pre("An accepted, invoiced or void estimate cannot be edited.");
        return null;
      };
      return tx(async (db) => {
        const cur = await getOwned(type, accountId, id, db, { forUpdate: true });
        const why = notEditable(cur);
        if (why) throw why;
        const patch = { ...doc, updated_at: now };
        if (type === "invoice" && cur.recurring && doc.recurring) {
          patch.recurring_cycles = cur.recurring_cycles || 0;
          patch.recurring_next_at = cur.recurring_cycles ? cur.recurring_next_at : doc.recurring_next_at;
        }
        if (type === "invoice") Object.assign(patch, { checkout_session_id: null, checkout_session_expires_at: null });
        return writeDoc(db, type, id, { ...cur, ...patch });
      });
    }
    const row = { ...doc, account_id: accountId, created_at: now };
    if (type === "invoice") Object.assign(row, { status: doc.recurring ? "recurring" : "draft", public_token: token(), reminders_sent: [] });
    if (type === "estimate") Object.assign(row, { status: "draft", public_token: token() });
    if (type === "link") row.public_token = token();
    if (type === "coupon") row.uses = 0;
    const newIdv = newId();
    return tx(async (db) => {
      if (type === "invoice" && doc.gst && !doc.recurring) row.number = null; // numbered when issued
      else if (type === "estimate" || (type === "invoice" && !doc.recurring)) row.number = await reserveNumber(db, accountId, type);
      else if (type === "invoice") row.number = "RECURRING";
      return writeDoc(db, type, newIdv, row);
    });
  }

  async function remove(type, accountId, id) {
    if (!["product", "invoice", "link", "estimate", "coupon"].includes(type)) throw bad(type === "credit_note" ? "Credit notes are part of your tax records and cannot be deleted." : "This resource cannot be deleted.");
    const cur = await getOwned(type, accountId, id);
    if (type === "invoice") {
      if (SETTLED.includes(cur.status)) throw pre("Paid invoices cannot be deleted. Refund the payment instead.");
      const issued = cur.status !== "recurring" && (cur.status !== "draft" || Boolean(cur.sent_at));
      if (issued) {
        if (cur.status !== "void") await invoiceAction(accountId, id, "void");
        return { ok: true, voided: true };
      }
    }
    await tx((db) => db.query(`DELETE FROM ${TABLE[type]} WHERE id = $1 AND sub_account_id = $2`, [id, accountId]));
    return { ok: true };
  }

  /* ---- delivery ---- */
  async function deliver(accountId, { kind, doc, channels = { email: true, sms: false }, reminder = null }) {
    const settings = await getSettings(accountId);
    const business = await businessFor(accountId, settings);
    const url = publicUrl(kind, doc.public_token);
    const msg = documentEmail({ kind, business, doc, url, reminder, online: kind === "invoice" && (await connection(accountId, settings)).online_checkout });
    const out = { url };
    let phone = doc.customer_phone;
    let email = doc.customer_email;
    let contact = null;
    if (doc.contact_id) {
      contact = (await pool.query("SELECT email, phone, dnd, dnd_settings FROM contacts WHERE sub_account_id = $1 AND id = $2 AND deleted_at IS NULL", [accountId, doc.contact_id])).rows[0] || null;
      if (contact) { phone = phone || contact.phone || ""; email = email || String(contact.email || "").toLowerCase(); }
    }
    const dnd = (ch) => Boolean(contact?.dnd_settings?.all || contact?.dnd_settings?.[ch]);
    if (channels.email) {
      if (!email) out.email = { ok: false, error: "No email address on this customer." };
      else if (contact?.dnd || dnd("all")) out.email = { ok: false, error: "This contact has Do Not Disturb on." };
      else if (!notify?.email) out.email = { ok: false, error: "Email sending is not available." };
      else {
        try {
          const pdf = await pdfFor(kind, doc).catch(() => null);
          const attachments = pdf ? [{ filename: pdf.filename, contentType: "application/pdf", content: Buffer.from(pdf.base64, "base64") }] : [];
          await notify.email({ accountId, to: email, subject: msg.subject, html: msg.html, text: msg.text, replyTo: business.email || undefined, senderName: business.name, category: kind, attachments });
          out.email = { ok: true, to: email };
        }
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

  /* ---- invoices ---- */
  async function invoiceAction(accountId, id, action, payload = {}) {
    const now = iso(clock());
    if (action === "send" || action === "resend") {
      const channels = payload.channels || { email: true, sms: false };
      const claim = await tx(async (db) => {
        const cur = await getOwned("invoice", accountId, id, db, { forUpdate: true });
        if (cur.status === "recurring") throw pre("This is a recurring schedule. Invoices are created and sent from it automatically.");
        if (["paid", "void", "refunded", "partially_refunded"].includes(cur.status)) throw pre(`Invoice is already ${cur.status.replace("_", " ")}.`);
        if (cur.send_lock_until && Date.parse(cur.send_lock_until) > clock()) throw pre("This invoice is being sent right now. Wait a moment, then refresh.");
        if (action === "send" && ["sent", "partially_paid"].includes(cur.status)) return { already: true, cur };
        const issued = await issueNumber(db, accountId, cur);
        const next = { ...cur, ...(issued || {}), status: cur.status === "partially_paid" ? "partially_paid" : "sent", sent_at: cur.sent_at || now, last_sent_at: now, send_lock_until: iso(clock() + SEND_LOCK_MS) };
        await writeDoc(db, "invoice", id, next);
        return { cur: next };
      });
      const url = publicUrl("invoice", claim.cur.public_token);
      if (claim.already) return { ok: true, already_sent: true, url, number: claim.cur.number, delivery: { url } };
      let delivery = null;
      try {
        delivery = (channels.email || channels.sms) ? await deliver(accountId, { kind: "invoice", doc: claim.cur, channels }) : { url };
      } finally {
        await tx(async (db) => {
          const cur = await getOwned("invoice", accountId, id, db, { forUpdate: true });
          await writeDoc(db, "invoice", id, { ...cur, send_lock_until: null, ...(delivery ? { last_delivery: { email: delivery.email || null, sms: delivery.sms || null, at: now } } : {}) });
        });
      }
      return { ok: true, url: delivery.url, number: claim.cur.number, delivery };
    }
    if (action === "credit_note") {
      const amt = payload.amount_cents === undefined || payload.amount_cents === null || payload.amount_cents === "" ? null : cents(payload.amount_cents, "Credit amount");
      if (amt !== null && amt <= 0) throw bad("Enter an amount above zero, or leave it empty to credit everything that is left.");
      const out = await issueCreditNote(accountId, id, { amountCents: amt, reason: str(payload.reason, 200) || "Credit note", source: "manual" });
      return { ok: true, credit_note: out.credit_note };
    }
    const update = (check, patch) => tx(async (db) => {
      const cur = await getOwned("invoice", accountId, id, db, { forUpdate: true });
      check(cur);
      return writeDoc(db, "invoice", id, { ...cur, ...patch(cur) });
    });
    if (action === "void") {
      const refuse = (cur) => { if (["paid", "partially_paid", "partially_refunded"].includes(cur.status)) throw pre("Refund the payment instead of voiding this invoice."); };
      const inv = await getOwned("invoice", accountId, id);
      refuse(inv);
      if (inv.status === "void") return { ok: true };
      const voided = await update(refuse, () => ({ status: "void", voided_at: now, recurring_active: false, checkout_session_id: null }));
      let creditNote = null;
      if (voided.gst && voided.number && (Number(voided.total_cents) || 0) > (Number(voided.credited_cents) || 0)) {
        creditNote = (await issueCreditNote(accountId, id, { reason: "Invoice cancelled", source: "void", id: `cn_void_${id}` })).credit_note || null;
      }
      return { ok: true, ...(creditNote ? { credit_note: creditNote } : {}) };
    }
    if (action === "stop_recurring" || action === "resume_recurring") {
      const inv = await getOwned("invoice", accountId, id);
      if (!inv.recurring) throw pre("This invoice does not repeat.");
      await update(() => {}, () => ({ recurring_active: action === "resume_recurring" }));
      return { ok: true };
    }
    if (action === "record_payment") {
      const method = ["cash", "cheque", "bank_transfer", "upi", "other"].includes(payload.method) ? payload.method : "other";
      const txId = newId();
      const r = await tx(async (db) => {
        const cur = await getOwned("invoice", accountId, id, db, { forUpdate: true });
        if (cur.status === "paid") throw pre("Invoice is already paid.");
        if (["void", "recurring", "refunded", "partially_refunded"].includes(cur.status)) throw pre("This invoice cannot take a payment.");
        const amount = payload.amount_cents === undefined || payload.amount_cents === null || payload.amount_cents === "" ? invoiceDue(cur) : cents(payload.amount_cents, "Amount");
        if (!(amount > 0)) throw bad("Nothing is left to pay on this invoice.");
        const paidIds = paymentIds(cur);
        const issued = await issueNumber(db, accountId, cur);
        const number = issued?.number || cur.number;
        await writeDoc(db, "transaction", txId, {
          account_id: accountId, source: "invoice", source_id: id, description: `${number} - ${cur.customer_name}`, customer_name: cur.customer_name, customer_email: cur.customer_email || "",
          contact_id: cur.contact_id || null, amount_cents: amount, currency: cur.currency || "usd", status: "succeeded", method, mode: "manual", reference: str(payload.reference, 120), created_at: now,
        });
        const paid = (Number(cur.amount_paid_cents) || 0) + amount;
        const owed = invoiceOwed(cur);
        const full = paid >= owed;
        await writeDoc(db, "invoice", id, {
          ...cur, ...(issued || {}), status: full ? "paid" : "partially_paid", ...(full ? { paid_at: now, paid_via: method } : {}), amount_paid_cents: paid, amount_due_cents: Math.max(owed - paid, 0),
          payment_transaction_ids: [...paidIds, txId], transaction_id: cur.transaction_id || txId, needs_review: false, review_reason: null, paid_test_mode: false, last_payment_at: now,
        });
        return { first: paidIds.length === 0, couponId: cur.coupon_id || null };
      });
      if (r.first && r.couponId) await redeemCoupon(r.couponId);
      return { ok: true, transaction_id: txId };
    }
    throw bad("Unknown action.");
  }

  /**
   * Books one provider payment against an invoice (the webhook / online confirmation), comparing it with what is
   * owed: paid / partially_paid (underpaid, flagged) / currency mismatch (flagged, nothing counted) / duplicate.
   * Idempotent per transaction id. Writes the transaction row too.
   */
  async function settleInvoice(invoiceId, { txId, amount, currency = null, method, provider = "razorpay", providerPaymentId = null, contactId = null }) {
    const now = iso(clock());
    return tx(async (db) => {
      const cur = await getDoc(db, "invoice", invoiceId, { forUpdate: true });
      if (!cur) return { missing: true };
      const paidIds = paymentIds(cur);
      if (paidIds.includes(txId)) return { already: true, status: cur.status };
      const invCurrency = String(cur.currency || "usd").toLowerCase();
      const payCurrency = String(currency || invCurrency).toLowerCase();
      const txDoc = {
        account_id: cur.account_id, source: "invoice", source_id: invoiceId, description: `${cur.number || "Invoice"} - ${cur.customer_name || ""}`, customer_name: cur.customer_name || "", customer_email: cur.customer_email || "",
        contact_id: cur.contact_id || contactId || null, amount_cents: Number(amount) || 0, currency: payCurrency, status: "succeeded", method: method || "online", mode: provider, provider_payment_id: providerPaymentId, created_at: now,
      };
      if (["paid", "refunded", "partially_refunded", "void"].includes(cur.status)) {
        await writeDoc(db, "transaction", txId, { ...txDoc, duplicate_payment: true, needs_refund: true, duplicate_of: cur.transaction_id || null, review_reason: cur.status === "void" ? "paid_after_void" : "duplicate_payment" });
        return { duplicate_payment: true, status: cur.status };
      }
      const patch = { payment_transaction_ids: [...paidIds, txId], last_payment_at: now };
      if (!cur.transaction_id) patch.transaction_id = txId;
      if (contactId && !cur.contact_id) patch.contact_id = contactId;
      if (payCurrency !== invCurrency) {
        Object.assign(patch, { needs_review: true, review_reason: "currency_mismatch", reminders_paused: true, unmatched_payment: { transaction_id: txId, amount_cents: amount, currency: payCurrency } });
        await writeDoc(db, "transaction", txId, { ...txDoc, needs_review: true, review_reason: "currency_mismatch" });
      } else {
        const total = invoiceOwed(cur);
        const paid = (Number(cur.amount_paid_cents) || 0) + (Number(amount) || 0);
        Object.assign(patch, { amount_paid_cents: paid, amount_due_cents: Math.max(total - paid, 0) });
        if (paid >= total) Object.assign(patch, { status: "paid", paid_at: now, paid_via: method || provider, needs_review: paid > total, review_reason: paid > total ? "overpaid" : null, overpaid_cents: Math.max(paid - total, 0) });
        else Object.assign(patch, { status: "partially_paid", needs_review: true, review_reason: "underpaid" });
        await writeDoc(db, "transaction", txId, txDoc);
      }
      await writeDoc(db, "invoice", invoiceId, { ...cur, ...patch });
      return { status: patch.status || cur.status, first: paidIds.length === 0 };
    });
  }

  /* ---- credit notes ---- */
  async function issueCreditNote(accountId, invoiceId, { amountCents = null, reason = "", source = "manual", id = null, refundTxId = null } = {}) {
    const now = clock();
    return tx(async (db) => {
      const cnId = id || newId();
      if (id) {
        const ex = await getDoc(db, "credit_note", id);
        if (ex) return { duplicate: true, credit_note: ex };
      }
      const inv = await getOwned("invoice", accountId, invoiceId, db, { forUpdate: true });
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
      let c;
      try { c = gst.creditLines(lines, inv.credit_lines || [], amount); } catch (err) { throw bad(err.message); }
      const day = gst.istDate(now);
      const number = await reserveNumber(db, accountId, "credit_note", inv.gst ? { gstDate: day } : {});
      const note = {
        account_id: accountId, invoice_id: invoiceId, invoice_number: inv.number, invoice_date: inv.issue_date || String(inv.created_at || "").slice(0, 10),
        invoice_total_minor: Number(inv.total_cents) || 0, number, date: day, status: "issued", reason: str(reason, 200) || "Credit note", source,
        refund_transaction_id: refundTxId, customer_name: inv.customer_name || "", customer_email: inv.customer_email || "", customer_phone: inv.customer_phone || "",
        contact_id: inv.contact_id || null, currency: inv.currency || "usd", lines: c.lines, subtotal_cents: c.totals.taxable_minor, tax_cents: c.totals.tax_minor,
        total_cents: c.totals.total_minor, tax_name: inv.tax_name || "",
        gst: inv.gst ? { version: inv.gst.version || 1, supply: inv.gst.supply, seller: inv.gst.seller, buyer: inv.gst.buyer, lines: c.lines, totals: c.totals } : null,
        public_token: token(), created_at: iso(now),
      };
      await writeDoc(db, "credit_note", cnId, note);
      const patch = { credited_cents: credited + c.totals.total_minor, credit_lines: c.credited, credit_note_ids: [...(inv.credit_note_ids || []), cnId], last_credit_note_at: iso(now) };
      if (source === "manual") {
        patch.credited_open_cents = (Number(inv.credited_open_cents) || 0) + c.totals.total_minor;
        const after = { ...inv, ...patch };
        if (["sent", "partially_paid"].includes(inv.status)) {
          patch.amount_due_cents = invoiceDue(after);
          if (!(Number(inv.amount_paid_cents) > 0) && invoiceOwed(after) <= 0) Object.assign(patch, { status: "void", voided_at: iso(now), void_reason: "credited" });
          else if (invoiceDue(after) <= 0) Object.assign(patch, { status: "paid", paid_at: inv.paid_at || iso(now), needs_review: false, review_reason: null });
        }
      }
      await writeDoc(db, "invoice", invoiceId, { ...inv, ...patch });
      return { credit_note: { id: cnId, ...note } };
    });
  }

  /* ---- transactions ---- */
  async function recordManual(accountId, input) {
    const amount = cents(input.amount_cents, "Amount");
    if (amount <= 0) throw bad("Amount must be greater than zero.");
    const method = ["cash", "cheque", "bank_transfer", "upi", "other"].includes(input.method) ? input.method : "other";
    await assertMine(accountId, input.contact_id);
    const status = input.status === "pending" ? "pending" : "succeeded";
    const { currency } = await getSettings(accountId);
    const id = newId();
    return tx((db) => writeDoc(db, "transaction", id, {
      account_id: accountId, source: "manual", source_id: null, description: str(input.description, 200) || "Manual payment", customer_name: str(input.customer_name, 120),
      customer_email: str(input.customer_email, 200).toLowerCase(), contact_id: input.contact_id ? String(input.contact_id).slice(0, 64) : null, amount_cents: amount, currency, status, method, mode: "manual",
      reference: str(input.reference, 120), created_at: iso(clock()),
    }));
  }

  async function refund(accountId, txId, { amountCents = null, reason = "" } = {}) {
    const t = await getOwned("transaction", accountId, txId);
    if (!["succeeded", "partially_refunded"].includes(t.status)) throw pre("Only succeeded payments can be refunded.");
    const already = Number(t.refunded_cents || 0);
    const left = t.amount_cents - already;
    const amount = amountCents == null || amountCents === "" ? left : cents(amountCents, "Refund amount");
    if (!(amount > 0 && amount <= left)) throw bad(`You can refund up to ${money(left, t.currency)}.`);
    let refundId = null;
    if (t.mode === "razorpay") {
      if (!providers.razorpay.configured) throw pre("Razorpay is not connected on this server. Refund this payment in the Razorpay dashboard.");
      if (!t.provider_payment_id) throw pre("Razorpay hasn't confirmed this payment's details yet. Try again in a minute.");
      const r = await providers.razorpay.refund({ paymentId: t.provider_payment_id, amountMinor: amount, idempotencyKey: `rf_${txId}_${already + amount}` });
      refundId = r.refundId || null;
    }
    const refunded = already + amount;
    const status = refunded >= t.amount_cents ? "refunded" : "partially_refunded";
    await tx(async (db) => {
      const cur = await getOwned("transaction", accountId, txId, db, { forUpdate: true });
      await writeDoc(db, "transaction", txId, { ...cur, status, refunded_cents: refunded, refunded_at: iso(clock()), refund_reason: str(reason, 200), refund_ids: [...(cur.refund_ids || []), refundId].filter(Boolean) });
      if (cur.source === "invoice" && cur.source_id && !cur.duplicate_payment) {
        const inv = await getDoc(db, "invoice", cur.source_id, { forUpdate: true });
        if (inv && inv.account_id === accountId) await writeDoc(db, "invoice", inv.id, { ...inv, status: status === "refunded" && paymentIds(inv).length > 1 ? "partially_refunded" : status });
      }
    });
    let cn = null;
    if (t.source === "invoice" && t.source_id && !t.duplicate_payment) {
      cn = await issueCreditNote(accountId, t.source_id, { amountCents: amount, reason: str(reason, 200) || "Refund", source: "refund", id: `cn_${txId}_${refunded}`, refundTxId: txId }).catch(() => null);
    }
    return { ok: true, status, refunded_cents: refunded, ...(cn?.credit_note ? { credit_note: { id: cn.credit_note.id, number: cn.credit_note.number } } : {}) };
  }

  async function redeemCoupon(couponId) {
    await tx(async (db) => {
      const c = await getDoc(db, "coupon", couponId, { forUpdate: true });
      if (c) await writeDoc(db, "coupon", couponId, { ...c, uses: (Number(c.uses) || 0) + 1 });
    });
  }

  /* ---- estimates ---- */
  async function estimateAction(accountId, id, action, payload = {}) {
    const now = iso(clock());
    if (action === "send") {
      const claim = await tx(async (db) => {
        const cur = await getOwned("estimate", accountId, id, db, { forUpdate: true });
        if (["invoiced", "void"].includes(cur.status)) throw pre(`Estimate is already ${cur.status}.`);
        const next = { ...cur, status: ["accepted", "declined"].includes(cur.status) ? cur.status : "sent", sent_at: cur.sent_at || now, last_sent_at: now };
        await writeDoc(db, "estimate", id, next);
        return next;
      });
      const channels = payload.channels || { email: true, sms: false };
      const delivery = (channels.email || channels.sms) ? await deliver(accountId, { kind: "estimate", doc: claim, channels }) : { url: publicUrl("estimate", claim.public_token) };
      await tx(async (db) => {
        const cur = await getOwned("estimate", accountId, id, db, { forUpdate: true });
        await writeDoc(db, "estimate", id, { ...cur, last_delivery: { email: delivery.email || null, sms: delivery.sms || null, at: now } });
      });
      return { ok: true, url: delivery.url, delivery };
    }
    const update = (check, patch) => tx(async (db) => {
      const cur = await getOwned("estimate", accountId, id, db, { forUpdate: true });
      check(cur);
      return writeDoc(db, "estimate", id, { ...cur, ...patch });
    });
    if (action === "void") {
      await update((cur) => { if (cur.status === "invoiced") throw pre("This estimate was already turned into an invoice."); }, { status: "void", voided_at: now });
      return { ok: true };
    }
    if (action === "mark_accepted") {
      await update((cur) => { if (!["draft", "sent", "declined", "expired"].includes(cur.status)) throw pre(`Estimate is ${cur.status}.`); }, { status: "accepted", accepted_at: now, accepted_by: "staff" });
      return { ok: true };
    }
    if (action === "convert") {
      const settings = await getSettings(accountId);
      const invId = newId();
      const number = await tx(async (db) => {
        const cur = await getOwned("estimate", accountId, id, db, { forUpdate: true });
        if (cur.status === "invoiced") throw pre("This estimate was already turned into an invoice.");
        if (cur.status === "void") throw pre("A void estimate cannot be invoiced.");
        const num = cur.gst ? null : await reserveNumber(db, accountId, "invoice");
        await writeDoc(db, "invoice", invId, {
          account_id: accountId, customer_name: cur.customer_name, customer_email: cur.customer_email || "", customer_phone: cur.customer_phone || "", contact_id: cur.contact_id || null,
          customer_gstin: cur.customer_gstin || "", customer_state_code: cur.customer_state_code || "", customer_country: cur.customer_country || "", customer_address: cur.customer_address || "",
          title: cur.title === "Estimate" ? "Invoice" : cur.title, items: cur.items, discount_percent: cur.discount_percent || 0, tax_rate_id: cur.tax_rate_id || null, tax_name: cur.tax_name || "",
          tax_percent: cur.tax_percent || 0, coupon_code: cur.coupon_code || null, coupon_id: cur.coupon_id || null, subtotal_cents: cur.subtotal_cents, discount_cents: cur.discount_cents,
          coupon_discount_cents: cur.coupon_discount_cents || 0, tax_cents: cur.tax_cents, total_cents: cur.total_cents, gst: cur.gst || null, notes: cur.notes || "", terms: cur.terms || "", currency: cur.currency || "usd",
          issue_date: today(), due_date: addDays(today(), termsDays(settings)), status: "draft", number: num, public_token: token(), reminders_sent: [], estimate_id: id, created_at: now,
        });
        await writeDoc(db, "estimate", id, { ...cur, status: "invoiced", invoice_id: invId, invoiced_at: now });
        return num;
      });
      let delivery = null;
      if (payload.send) delivery = (await invoiceAction(accountId, invId, "send", { channels: payload.channels || { email: true } })).delivery;
      return { ok: true, invoice_id: invId, number, delivery };
    }
    throw bad("Unknown action.");
  }

  /** The customer accepts / declines on the public page. */
  async function estimateRespond(tokenValue, { accept, name = "", reason = "" }) {
    const est = await findByToken("estimate", tokenValue);
    if (!["sent", "draft"].includes(est.status)) throw pre(`This estimate is ${est.status}.`);
    if (est.expires_on && est.expires_on < today()) throw pre("This estimate has expired.");
    const now = iso(clock());
    await tx(async (db) => {
      const cur = await getDoc(db, "estimate", est.id, { forUpdate: true });
      if (!["sent", "draft"].includes(cur.status)) throw pre(`This estimate is ${cur.status}.`);
      await writeDoc(db, "estimate", est.id, { ...cur, ...(accept ? { status: "accepted", accepted_at: now, accepted_name: str(name, 120) || cur.customer_name, accepted_by: "customer" } : { status: "declined", declined_at: now, decline_reason: str(reason, 500) }) });
    });
    return { ok: true, status: accept ? "accepted" : "declined" };
  }

  /* ---- subscriptions ---- */
  async function cancelSubscription(accountId, id, { atPeriodEnd = false } = {}) {
    const now = iso(clock());
    const next = await tx(async (db) => {
      const sub = await getOwned("subscription", accountId, id, db, { forUpdate: true });
      if (sub.status === "canceled") throw pre("This subscription is already canceled.");
      const patch = atPeriodEnd && ["active", "trialing"].includes(sub.status) ? { cancel_at_period_end: true, cancel_requested_at: now } : { status: "canceled", canceled_at: now, ended_at: now, cancel_at_period_end: false };
      return writeDoc(db, "subscription", id, { ...sub, ...patch });
    });
    return { ok: true, status: next.status, cancel_at_period_end: Boolean(next.cancel_at_period_end) };
  }
  async function resumeSubscription(accountId, id) {
    await tx(async (db) => {
      const sub = await getOwned("subscription", accountId, id, db, { forUpdate: true });
      if (!sub.cancel_at_period_end || sub.status === "canceled") throw pre("Only a subscription set to cancel at period end can be resumed.");
      await writeDoc(db, "subscription", id, { ...sub, cancel_at_period_end: false, cancel_requested_at: null });
    });
    return { ok: true };
  }

  /** A subscription created by hand (manual provider): the product's price and interval, invoiced each period by the sweep. */
  async function createSubscription(accountId, input = {}) {
    const product = await getOwned("product", accountId, String(input.product_id || ""));
    if (product.interval === "one_time") throw bad("Pick a recurring product.");
    const contact = cleanContact(input);
    if (!contact.customer_name && !contact.customer_email) throw bad("Customer name or email is required.");
    await assertMine(accountId, contact.contact_id);
    const nowMs = clock();
    const trialDays = Number(product.trial_days || 0);
    const anchor = trialDays > 0 ? nowMs + trialDays * DAY : nowMs;
    const count = product.interval_count || 1;
    const id = newId();
    return tx((db) => writeDoc(db, "subscription", id, {
      account_id: accountId, product_id: product.id, product_name: product.name, customer_name: contact.customer_name, customer_email: contact.customer_email, customer_phone: contact.customer_phone,
      contact_id: contact.contact_id, price_cents: product.price_cents, interval: product.interval, interval_count: count, currency: product.currency || "usd",
      status: trialDays > 0 ? "trialing" : "active", mode: "manual", anchor_at: iso(anchor), cycles: 0,
      current_period_start: iso(nowMs), current_period_end: iso(anchor), next_billing_at: iso(anchor), cancel_at_period_end: false, retry_count: 0, next_retry_at: null,
      channels: { email: input.channels?.email !== false, sms: Boolean(input.channels?.sms) }, created_at: iso(nowMs),
    }));
  }

  /* ---- stats / public ---- */
  async function stats(accountId) {
    const [txs, invoices, subs] = await Promise.all([list("transaction", accountId), list("invoice", accountId), list("subscription", accountId)]);
    const collected = txs.filter((t) => ["succeeded", "partially_refunded"].includes(t.status) && !t.duplicate_payment);
    const net = (t) => t.amount_cents - Number(t.refunded_cents || 0);
    const monthStart = `${today().slice(0, 7)}-01`;
    const running = subs.filter((s) => ["active", "trialing", "past_due"].includes(s.status));
    const open = invoices.filter((i) => ["sent", "partially_paid"].includes(i.status));
    return {
      gross_cents: collected.reduce((s, t) => s + net(t), 0), month_cents: collected.filter((t) => (t.created_at || "") >= monthStart).reduce((s, t) => s + net(t), 0),
      transactions: collected.length, outstanding_cents: open.reduce((s, i) => s + invoiceDue(i), 0), draft_cents: invoices.filter((i) => i.status === "draft").reduce((s, i) => s + i.total_cents, 0),
      overdue: open.filter((i) => i.due_date && i.due_date < today()).length, needs_review: invoices.filter((i) => i.needs_review).length, active_subscriptions: running.length,
      mrr_cents: running.filter((s) => s.status !== "past_due").reduce((s, x) => s + monthlyValue(x.price_cents, x.interval, x.interval_count), 0),
      test_gross_cents: 0, test_transactions: 0, test_subscriptions: 0,
    };
  }

  async function findByToken(type, tokenValue) {
    if (!["invoice", "link", "estimate", "credit_note"].includes(type)) throw bad("Unknown payment page.");
    const { rows } = await pool.query(`SELECT id, doc FROM ${TABLE[type]} WHERE ${type === "credit_note" ? "doc->>'public_token'" : "public_token"} = $1 LIMIT 1`, [String(tokenValue || "")]);
    const doc = fromRow(rows[0]);
    if (!doc || (type === "invoice" && doc.status === "recurring")) throw bad("This payment page does not exist.");
    return doc;
  }

  function gstView(doc, g = doc.gst, kind = "invoice") {
    if (!g?.supply) return null;
    const pos = g.supply.place_of_supply || {};
    return {
      title: gst.docTitle(g, kind), tax: g.supply.tax, b2b: Boolean(g.supply.b2b), export: Boolean(g.supply.export),
      place_of_supply: g.supply.export ? `Outside India (${g.supply.country})` : gst.posLabel(pos.code),
      seller: { gstin: g.seller?.gstin || "", legal_name: g.seller?.legal_name || "", state: gst.stateName(g.seller?.state_code), state_code: g.seller?.state_code || "", registration: g.seller?.registration || "" },
      buyer: { gstin: g.buyer?.gstin || "", state: gst.stateName(g.buyer?.state_code), state_code: g.buyer?.state_code || "", country: g.buyer?.country || "IN" },
      lines: (g.lines || []).map((l) => ({ name: l.name, hsn_sac: l.hsn_sac, qty: l.qty, unit_minor: l.unit_minor, gst_rate: l.gst_rate, taxable_minor: l.taxable_minor, tax_minor: l.tax_minor, total_minor: l.total_minor })),
      totals: g.totals, summary: gst.rateSummary(g.lines || []), notes: gst.docNotes(g), amount_in_words: gst.amountInWords(g.totals?.total_minor ?? 0, doc.currency || "inr"),
    };
  }

  const storedTotals = (doc) => ({ subtotal_cents: doc.subtotal_cents, discount_cents: doc.discount_cents || 0, tax_cents: doc.tax_cents || 0, total_cents: doc.total_cents });

  /** A document as its customer sees it (the public page, and the editor's preview). */
  function publicView(type, doc, { business, conn, totals = storedTotals(doc), coupon = null, g = doc.gst || null, recurring = [] }) {
    const status = type === "link" ? (doc.is_active ? "open" : "inactive") : type === "estimate" && doc.status === "sent" && doc.expires_on && doc.expires_on < today() ? "expired" : doc.status;
    return {
      type, business_name: business.name, business_logo_url: business.logo_url || "", business_email: business.email, business_phone: business.phone, title: doc.title || doc.name, description: doc.description || "",
      number: doc.number || null, customer_name: doc.customer_name || null, customer_address: doc.customer_address || "", items: doc.items, ...totals, tax_name: doc.tax_name || "",
      coupon: coupon || (doc.coupon_code ? { code: doc.coupon_code, discount_cents: doc.coupon_discount_cents || 0 } : null), business_address: business.address || "",
      customer_gstin: doc.customer_gstin || "", gst: gstView({ ...doc, ...totals }, g, type === "estimate" ? "estimate" : "invoice"),
      currency: doc.currency || "usd", status, due_date: doc.due_date || null, expires_on: doc.expires_on || null, notes: doc.notes || "", terms: doc.terms || "", issue_date: doc.issue_date || null,
      payments_ready: conn.online_checkout, mode: conn.mode, test_mode: conn.online_checkout && !conn.livemode, online_checkout: conn.online_checkout,
      pay_offline_note: conn.online_checkout ? null : payOfflineNote({ business, doc, type }),
      allow_coupons: type === "link" ? Boolean(doc.allow_coupons) : false, collect_phone: Boolean(doc.collect_phone), recurring: recurring.length > 0, recurring_items: recurring,
      accepted_at: doc.accepted_at || null, accepted_name: doc.accepted_name || null, invoice_paid_at: doc.paid_at || null,
      ...(type === "invoice" ? { amount_paid_cents: Number(doc.amount_paid_cents) || 0, amount_due_cents: invoiceDue(doc), on_hold: doc.review_reason === "currency_mismatch" } : {}),
      test_cards: [],
    };
  }

  /** What the public /pay/:type/:token page shows (Firebase getPublic shape; no test cards). */
  async function getPublic(type, tokenValue, { couponCode = null } = {}) {
    if (!["invoice", "link", "estimate"].includes(type)) throw bad("Unknown payment page.");
    const doc = await findByToken(type, tokenValue);
    const settings = await getSettings(doc.account_id);
    const conn = await connection(doc.account_id, settings);
    const business = await businessFor(doc.account_id, settings);
    let totals = storedTotals(doc);
    let coupon = null;
    let g = doc.gst || null;
    if (type === "link" && couponCode) {
      if (!doc.allow_coupons) throw pre("Coupons cannot be used on this payment.");
      const c = await usableCoupon(doc.account_id, couponCode);
      const t = docTotals(doc, { coupon: c, discountPercent: 0 });
      totals = { subtotal_cents: t.subtotal_cents, discount_cents: t.discount_cents, tax_cents: t.tax_cents, total_cents: t.total_cents, coupon_discount_cents: t.coupon_discount_cents };
      if (t.gst) g = t.gst;
      coupon = { code: c.code, name: c.name, discount_cents: t.coupon_discount_cents };
    }
    const recurring = [];
    if (type === "link") {
      for (const item of (doc.items || []).filter((i) => i.product_id)) {
        const p = await getDoc(pool, "product", item.product_id);
        if (p && p.account_id === doc.account_id && p.interval !== "one_time") recurring.push({ name: p.name, interval: p.interval, interval_count: p.interval_count || 1, trial_days: p.trial_days || 0 });
      }
    }
    return publicView(type, doc, { business, conn, totals, coupon, g, recurring });
  }

  /** Online checkout (Razorpay when configured for the sub-account), else failed-precondition. */
  async function createCheckout(type, tokenValue, { payer = {} } = {}) {
    if (type !== "invoice") throw pre("This link can't be paid online yet. Contact the business to pay.");
    const doc = await findByToken("invoice", tokenValue);
    if (["paid", "void", "refunded", "partially_refunded", "draft"].includes(doc.status)) throw pre(`This invoice is ${doc.status.replace("_", " ")}.`);
    const due = invoiceDue(doc);
    if (!(due > 0)) throw pre("Nothing is left to pay on this invoice.");
    const settings = await getSettings(doc.account_id);
    const p = providers.forSettings(settings);
    const r = await p.createCheckout({ amountMinor: due, currency: doc.currency || "inr", reference: `pinv_${doc.id}`, description: `${doc.number || "Invoice"}`, prefill: { name: payer.name || doc.customer_name, email: payer.email || doc.customer_email, contact: payer.phone || doc.customer_phone }, account: settings.razorpay?.account_id || undefined });
    await tx(async (db) => {
      const cur = await getDoc(db, "invoice", doc.id, { forUpdate: true });
      await writeDoc(db, "invoice", doc.id, { ...cur, provider_order_id: r.orderId, provider_order_amount: due, checkout_started_at: iso(clock()) });
    });
    return { checkout: r.checkout, order_id: r.orderId, provider: p.name };
  }

  /** The browser's Checkout confirmation (signature-checked by the provider); the webhook does the same idempotently. */
  async function confirmCheckout(type, tokenValue, payload = {}) {
    const doc = await findByToken("invoice", tokenValue);
    const settings = await getSettings(doc.account_id);
    const p = providers.forSettings(settings);
    if (!doc.provider_order_id || payload.razorpay_order_id !== doc.provider_order_id) throw bad("This payment does not belong to this invoice.");
    const r = await p.confirmCheckout({ orderId: payload.razorpay_order_id, paymentId: payload.razorpay_payment_id, signature: payload.razorpay_signature, expectedAmountMinor: doc.provider_order_amount, currency: doc.currency || "inr" });
    if (r.status !== "succeeded") return { ok: false, status: r.status };
    const out = await settleInvoice(doc.id, { txId: `rzp_${r.paymentId}`, amount: r.amountMinor, currency: r.currency, method: "razorpay", provider: "razorpay", providerPaymentId: r.paymentId });
    return { ok: true, status: out.status || "paid" };
  }

  /** A provider webhook's normalized event (providers.normalizeEvent). Idempotent. */
  async function processProviderEvent(e) {
    if (e.type === "payment.succeeded") {
      let invoiceId = String(e.reference || "").startsWith("pinv_") ? String(e.reference).slice(5) : null;
      if (invoiceId && !(await getDoc(pool, "invoice", invoiceId))) invoiceId = null;
      if (!invoiceId && e.orderId) {
        const { rows } = await pool.query("SELECT id FROM pay_invoices WHERE doc->>'provider_order_id' = $1 LIMIT 1", [e.orderId]);
        invoiceId = rows[0]?.id || null;
      }
      if (!invoiceId) return { ignored: "unknown_reference" };
      return settleInvoice(invoiceId, { txId: `rzp_${e.paymentId}`, amount: e.amountMinor, currency: e.currency, method: e.method || "razorpay", provider: "razorpay", providerPaymentId: e.paymentId });
    }
    if (e.type === "refund.succeeded") {
      const { rows } = await pool.query("SELECT id, doc FROM pay_transactions WHERE doc->>'provider_payment_id' = $1 LIMIT 1", [e.paymentId]);
      if (!rows[0]) return { ignored: "unknown_payment" };
      const t = fromRow(rows[0]);
      if ((t.refund_ids || []).includes(e.refundId)) return { already: true };
      const amount = Math.min(Number(e.amountMinor) || 0, t.amount_cents - Number(t.refunded_cents || 0));
      if (!(amount > 0)) return { already: true };
      await tx(async (db) => {
        const cur = await getDoc(db, "transaction", t.id, { forUpdate: true });
        const refunded = Number(cur.refunded_cents || 0) + amount;
        await writeDoc(db, "transaction", t.id, { ...cur, status: refunded >= cur.amount_cents ? "refunded" : "partially_refunded", refunded_cents: refunded, refunded_at: iso(clock()), refund_ids: [...(cur.refund_ids || []), e.refundId] });
      });
      return { refunded: amount };
    }
    return { ignored: e.type };
  }

  /** Text-to-pay: a sent invoice for a contact (amount or product). */
  async function createPaymentLinkForContact(accountId, { contactId, amountCents = null, productId = null, description = "", send = null }) {
    const c = (await pool.query("SELECT id, first_name, last_name, email, phone FROM contacts WHERE sub_account_id = $1 AND id = $2 AND deleted_at IS NULL", [accountId, String(contactId || "")])).rows[0];
    if (!c) throw bad("Contact not found.");
    await assertMine(accountId, c.id);
    let items;
    if (productId) {
      const p = await getOwned("product", accountId, productId);
      items = [{ name: p.name, qty: 1, unit_cents: p.price_cents, product_id: p.id }];
    } else {
      const amt = cents(amountCents, "Amount");
      if (amt < 50) throw bad("Enter an amount of at least 0.50.");
      items = [{ name: str(description, 120) || "Payment", qty: 1, unit_cents: amt }];
    }
    const inv = await save("invoice", accountId, { customer_name: [c.first_name, c.last_name].filter(Boolean).join(" ") || c.email || "Customer", customer_email: c.email || "", customer_phone: c.phone || "", contact_id: c.id, items, title: str(description, 120) || "Invoice" });
    const sent = await invoiceAction(accountId, inv.id, "send", { channels: send || { email: false, sms: false } });
    return { ok: true, type: "invoice", id: inv.id, url: sent.url, amount_cents: inv.total_cents, token: inv.public_token, number: sent.number, delivery: sent.delivery };
  }

  /** The payer as a contact (matched by e-mail, else created), so payment workflows fire for them. */
  async function payerContactId(accountId, payer) {
    const email = String(payer?.email || "").trim().toLowerCase();
    if (!EMAIL_RE.test(email)) return null;
    const hit = await pool.query("SELECT id FROM contacts WHERE sub_account_id = $1 AND email_key = $2 AND deleted_at IS NULL LIMIT 1", [accountId, email]);
    if (hit.rows[0]) return hit.rows[0].id;
    const [first, ...rest] = String(payer.name || "").trim().split(/\s+/).filter(Boolean);
    const agency = (await pool.query("SELECT agency_id FROM sub_accounts WHERE id = $1", [accountId])).rows[0]?.agency_id || null;
    const row = await tx((db) => insertContact(db, { accountId, agencyId: agency, actorUid: null, source: "payments", input: parseContactInput({ first_name: first || email.split("@")[0], last_name: rest.join(" "), email, phone: String(payer.phone || "").slice(0, 40), status: "customer", source: "Payment" }) }));
    return row.id;
  }

  /* ---- PDFs ---- */
  /** The PDF writer prints a line's name and the notes: descriptions go behind the name, the terms after the notes. */
  function printable(doc) {
    const named = (l, i) => (i?.description ? { ...l, name: `${l.name} - ${i.description}` } : l);
    const items = doc.items || [];
    return {
      ...doc, ...(doc.items ? { items: items.map((i) => named(i, i)) } : {}),
      ...(doc.gst?.lines ? { gst: { ...doc.gst, lines: doc.gst.lines.map((l, k) => named(l, items[k])) } } : {}),
      ...(doc.terms ? { notes: [doc.notes, `Terms and conditions:\n${doc.terms}`].filter(Boolean).join("\n") } : {}),
    };
  }
  async function pdfFor(type, doc, { store = true } = {}) {
    const st = await getSettings(doc.account_id);
    const business = await businessFor(doc.account_id, st);
    const buf = Buffer.from(documentPdf.buildDocumentPdf({ type, doc: printable(doc), business, footer: st.invoice_footer || "" }));
    const name = `${String(doc.number || (type === "invoice" ? "draft-invoice" : type)).replace(/[^A-Za-z0-9._-]+/g, "-")}.pdf`;
    // A copy in the files store (accounts/<id>/payments/<type>/<id>.pdf) with a signed link, when files are set up.
    const url = store && storePdf ? await storePdf(`accounts/${doc.account_id}/payments/${type}/${doc.id}.pdf`, buf) : null;
    return { filename: name, base64: buf.toString("base64"), ...(url ? { url } : {}) };
  }
  const pdfOwned = async (accountId, type, id) => pdfFor(type, await getOwned(["invoice", "estimate", "credit_note"].includes(type) ? type : "invoice", accountId, id));
  const pdfPublic = async (type, tokenValue) => pdfFor(type, await findByToken(type, tokenValue));

  return {
    getSettings, saveSettings, settingsView, connection, gstAvailable, list, getOwned, save, preview, remove, deliver, invoiceAction, settleInvoice, issueCreditNote, recordManual, refund,
    estimateAction, estimateRespond, cancelSubscription, resumeSubscription, createSubscription, stats, findByToken, getPublic, createCheckout, confirmCheckout,
    processProviderEvent, createPaymentLinkForContact, payerContactId, pdfOwned, pdfPublic, reserveNumber, businessFor, writeDoc: (db, type, id, doc) => writeDoc(db, type, id, doc),
    getDocTx: (db, type, id) => getDoc(db, type, id, { forUpdate: true }), tx, publicUrl,
    withActor: (a, opts = {}) => createPaymentsService({ pool, providers, notify, appUrl, storePdf, clock, actor: a, onlyUid: opts.onlyUid || null }),
  };
}

export { addInterval, nthPeriod, reminderDue, docTotals };
