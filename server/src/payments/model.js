/**
 * Pure helpers of the Payments module, ported unchanged from functions/src/billing/payments.js (interval math, totals,
 * coupons, reminders, the invoice e-mail / SMS text). No database, no network: tested directly.
 */
import { gst } from "../billing/core.js";

export const DAY = 86400000;
export const CURRENCIES = ["inr", "usd", "eur", "gbp", "aud", "cad", "sgd", "aed"];
export const INTERVALS = ["day", "week", "month", "year"];
export const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
/** Invoice statuses that mean "money was taken": no edit, no delete, no void (refund instead). */
export const SETTLED = ["paid", "partially_paid", "refunded", "partially_refunded"];
export const UNPAID_SENT = ["sent", "viewed", "partially_paid", "overdue"];

/** Is this sub-account in India (country "IN" / "India", or an Indian time zone)? Then it invoices in INR by default. */
export const inIndia = (sub) => /^(in|ind|india)$/i.test(String(sub?.country || "").trim()) || /^Asia\/(Kolkata|Calcutta)$/.test(String(sub?.timezone || ""));

/** What the customer owes: total less credit notes that reduced it, less what was paid. */
export const invoiceOwed = (inv) => Math.max((Number(inv?.total_cents) || 0) - (Number(inv?.credited_open_cents) || 0), 0);
export const invoiceDue = (inv) => Math.max(invoiceOwed(inv) - (Number(inv?.amount_paid_cents) || 0), 0);

/** Calendar-correct interval math (months / years clamp to the month's last day, always counted from the anchor). */
export function addInterval(ms, interval, count = 1) {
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
export const nthPeriod = (anchorMs, interval, count, n) => addInterval(anchorMs, interval, (Number(count) || 1) * n);

export function monthlyValue(cents, interval, count = 1) {
  const c = Math.max(Number(count) || 1, 1);
  const perMonth = { day: 30.4375, week: 4.348125, month: 1, year: 1 / 12 }[interval] || 0;
  return Math.round((cents * perMonth) / c);
}

export function couponDiscount(coupon, amount) {
  if (!coupon || !(amount > 0)) return 0;
  if (coupon.type === "percent") return Math.min(Math.round(amount * (Number(coupon.value) / 100)), amount);
  return Math.min(Math.round(Number(coupon.value) || 0), amount);
}

/** Totals: subtotal -> manual % discount -> coupon -> tax on the remainder. */
export function computeTotals(items, { discountPercent = 0, coupon = null, taxPercent = 0 } = {}) {
  const subtotal = items.reduce((s, i) => s + i.qty * i.unit_cents, 0);
  const manual = Math.round(subtotal * (Number(discountPercent || 0) / 100));
  const couponCents = couponDiscount(coupon, subtotal - manual);
  const taxable = subtotal - manual - couponCents;
  const tax = Math.round(taxable * (Number(taxPercent || 0) / 100));
  return { subtotal_cents: subtotal, discount_cents: manual + couponCents, coupon_discount_cents: couponCents, tax_cents: tax, total_cents: taxable + tax };
}

/** GST totals of a document (subtotal, discount, coupon, then GST per line). */
export function gstTotals(items, { seller, buyer, discountPercent = 0, coupon = null, stored = null }) {
  const base = computeTotals(items, { discountPercent, coupon, taxPercent: 0 });
  const g = stored
    ? gst.recompute(stored, { discountMinor: base.discount_cents, buyer })
    : gst.buildGst({ seller, buyer, lines: items.map((i) => ({ name: i.name, hsn_sac: i.hsn_sac, qty: i.qty, unit_minor: i.unit_cents, gst_rate: i.gst_rate })), discountMinor: base.discount_cents });
  return {
    subtotal_cents: base.subtotal_cents, discount_cents: base.discount_cents, coupon_discount_cents: base.coupon_discount_cents,
    tax_cents: g.totals.tax_minor, total_cents: g.totals.total_minor, gst: g, tax_rate_id: null, tax_name: "GST", tax_percent: null,
  };
}

export const docTotals = (doc, { coupon = null, discountPercent = doc.discount_percent || 0 } = {}) => (doc.gst
  ? gstTotals(doc.items, { discountPercent, coupon, stored: doc.gst })
  : computeTotals(doc.items, { discountPercent, coupon, taxPercent: doc.tax_percent || 0 }));

export function couponProblem(coupon, nowMs) {
  if (!coupon || coupon.is_active === false) return "This coupon is not active.";
  if (coupon.expires_on && coupon.expires_on < new Date(nowMs).toISOString().slice(0, 10)) return "This coupon has expired.";
  if (Number(coupon.max_uses) > 0 && Number(coupon.uses || 0) >= Number(coupon.max_uses)) return "This coupon has reached its usage limit.";
  return null;
}

/**
 * How a customer pays a business that takes no payments online (the public invoice page): straight to the business.
 * UPI is only named for rupees. A payment link has no number to mention, so its name stands in.
 */
export function payOfflineNote({ business, doc, type = "invoice" }) {
  const how = String(doc.currency || "").toLowerCase() === "inr" ? "bank transfer, UPI or cash" : "bank transfer, check or cash";
  return `Pay ${business.name} directly (${how}) and mention ${type === "link" ? doc.name || "what you are paying for" : doc.number || "this invoice"}.`;
}

/** The reminder offset (days from the due date) due today and not sent yet; only the most recent missed one. */
export function reminderDue({ due_date: due, reminders_sent: sent = [] }, offsets, nowMs) {
  if (!due) return null;
  const today = Date.parse(`${new Date(nowMs).toISOString().slice(0, 10)}T00:00:00Z`);
  const diff = Math.round((today - Date.parse(`${due}T00:00:00Z`)) / DAY);
  const candidates = offsets.filter((o) => o <= diff && !sent.includes(o)).sort((a, b) => b - a);
  if (!candidates.length) return null;
  return { offset: candidates[0], skipped: candidates.slice(1) };
}

export const money = (cents, currency = "usd") => {
  const cur = String(currency || "usd").toUpperCase();
  try { return new Intl.NumberFormat(cur === "INR" ? "en-IN" : "en-US", { style: "currency", currency: cur }).format((cents || 0) / 100); } catch { return `${((cents || 0) / 100).toFixed(2)} ${cur}`; }
};

const dayText = (ymd) => (/^\d{4}-\d{2}-\d{2}$/.test(String(ymd || ""))
  ? new Intl.DateTimeFormat("en-GB", { day: "numeric", month: "short", year: "numeric", timeZone: "UTC" }).format(Date.parse(`${ymd}T12:00:00Z`))
  : "");
const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));

/**
 * The e-mail and the text message for an invoice / estimate / reminder (same wording as Firebase, plain layout).
 * `online`: the customer can pay on the page the link opens; without it the page only says how to pay the business.
 */
export function documentEmail({ kind, business, doc, url, reminder = null, online = false }) {
  const label = kind === "estimate" ? "Estimate" : doc.gst ? gst.docTitle(doc.gst) : "Invoice";
  const cur = doc.currency || "usd";
  const owed = kind === "estimate" ? doc.total_cents : invoiceDue(doc);
  const dueDay = dayText(doc.due_date);
  const due = dueDay ? `Due ${dueDay}` : dayText(doc.expires_on) ? `Valid until ${dayText(doc.expires_on)}` : "";
  const lead = reminder != null
    ? (reminder < 0 ? `A friendly reminder: invoice ${doc.number} is due in ${-reminder} day${reminder === -1 ? "" : "s"}.`
      : reminder === 0 ? `A friendly reminder: invoice ${doc.number} is due today.`
        : `Invoice ${doc.number} is ${reminder} day${reminder === 1 ? "" : "s"} overdue.`)
    : `${business.name} sent you ${kind === "estimate" ? "an estimate" : "an invoice"} for ${money(owed, cur)}.`;
  const rows = (doc.items || []).map((i) => [`${i.name} x ${i.qty}`, money(i.qty * i.unit_cents, cur)]);
  if (doc.discount_cents) rows.push(["Discount", `-${money(doc.discount_cents, cur)}`]);
  if (doc.tax_cents) rows.push([doc.gst ? "GST" : doc.tax_name || "Tax", money(doc.tax_cents, cur)]);
  rows.push(["Total", money(doc.total_cents, cur)]);
  if (kind !== "estimate" && Number(doc.amount_paid_cents) > 0) rows.push(["Balance due", money(owed, cur)]);
  const button = kind === "estimate" ? "Review Estimate" : online ? "Pay Invoice" : "View Invoice";
  const verb = kind === "estimate" ? "Review" : online ? "Pay" : "View it";
  const text = [`Hi ${doc.customer_name || "there"},`, `${lead}${due ? ` ${due}.` : ""}`, "", ...rows.map(([a, b]) => `${a}: ${b}`), "", `${button}: ${url}`,
    doc.notes ? `\n${doc.notes}` : "", `Questions? Reply to this email${business.phone ? ` or call ${business.phone}` : ""}.`].join("\n");
  const html = `<div style="font-family:Arial,sans-serif;font-size:14px;color:#222;max-width:560px">
<p>Hi ${esc(doc.customer_name || "there")},</p><p>${esc(lead)}${due ? ` ${esc(due)}.` : ""}</p>
<table style="width:100%;border-collapse:collapse">${rows.map(([a, b]) => `<tr><td style="padding:4px 0">${esc(a)}</td><td style="text-align:right">${esc(b)}</td></tr>`).join("")}</table>
<p><a href="${esc(url)}" style="display:inline-block;background:#2563eb;color:#fff;padding:10px 16px;border-radius:6px;text-decoration:none">${button}</a></p>
${doc.notes ? `<p style="color:#555">${esc(doc.notes)}</p>` : ""}<p style="color:#888;font-size:12px">${esc(business.name)}</p></div>`;
  const subject = reminder != null
    ? (reminder > 0 ? `Overdue: invoice ${doc.number} from ${business.name}` : `Reminder: invoice ${doc.number} from ${business.name}`)
    : `${label} ${doc.number || ""} from ${business.name}`;
  const sms = reminder != null
    ? `${business.name}: ${reminder > 0 ? `invoice ${doc.number} is overdue` : `reminder, invoice ${doc.number} is due${reminder === 0 ? " today" : ` in ${-reminder}d`}`} (${money(doc.total_cents, cur)}). ${verb} here: ${url}`
    : `${business.name}: ${kind === "estimate" ? "estimate" : "invoice"} ${doc.number} for ${money(doc.total_cents, cur)}. ${verb} here: ${url}`;
  return { subject: subject.slice(0, 200), html, text, sms };
}
