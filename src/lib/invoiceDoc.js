/**
 * The invoice / estimate form of the editor (src/pages/account/InvoiceEditorPage.jsx) and the payment link form: the
 * empty form, a stored document <-> the form, what is sent to the server, and the totals shown while typing.
 * documentTotals() follows the server's rule (server/src/payments/model.js computeTotals / gstTotals);
 * tests/invoice-doc.test.js runs both on the same documents, so the page never shows a total the server would not charge.
 * Pure: no DOM, no "@/" imports (Node tests load it).
 */
import { fromMinor, toMinor } from "./money.js";
import { previewGst, taxKind, gstinProblem } from "./gstModel.js";

export const MAX_ITEMS = 50;
export const MAX_QTY = 10000;
export const MAX_PRICE_MINOR = 100000000;

let seq = 0;
const key = () => `i${(seq += 1)}`;

/** Typed amount -> integer minor units (no float drift); empty is 0, anything unreadable NaN. */
export const toCents = (v, cur = "usd") => (v === "" || v == null ? 0 : toMinor(String(v), String(cur).toUpperCase()));
export const fromCents = (cents, cur = "usd") => (cents == null ? "" : String(fromMinor(cents, String(cur).toUpperCase())));
/** A typed quantity: a whole number, or NaN. Empty is 1, as on the server. */
export const toQty = (v) => {
  const s = String(v ?? "").trim();
  if (!s) return 1;
  return /^\d+$/.test(s) ? Number(s) : NaN;
};
/** The account's GST profile when GST invoicing is on (Settings -> GST), else null. */
export const gstOf = (settings) => (settings?.gst?.enabled ? settings.gst : null);
/** The buyer of a form: GSTIN, state, country ("IN" unless the customer is abroad). */
export const buyerOf = (e) => ({ gstin: e.customer_gstin || "", state_code: e.customer_state_code || "", country: e.customer_abroad ? (e.customer_country || "").toUpperCase() : "IN" });

/* ---- items ------------------------------------------------------------------------------------------------------ */

export const blankItem = () => ({ key: key(), name: "", description: "", qty: 1, price: "" });
export const itemFromProduct = (p, gst = null, cur = p.currency) => ({
  key: key(), name: p.name, description: p.description || "", qty: 1, price: fromCents(p.price_cents, cur), product_id: p.id,
  ...(gst ? { hsn_sac: p.hsn_sac || gst.default_sac || "", gst_rate: p.gst_rate ?? gst.default_gst_rate ?? 18 } : {}),
});
export const toApiItems = (items, cur, gst = null) => items.map((i) => ({
  name: i.name, ...(i.description ? { description: i.description } : {}), qty: toQty(i.qty), unit_cents: toCents(i.price, cur), product_id: i.product_id || null,
  ...(gst ? { hsn_sac: i.hsn_sac ?? gst.default_sac ?? "", gst_rate: i.gst_rate ?? gst.default_gst_rate ?? 18 } : {}),
}));
export const fromApiItems = (items, cur) => (items || []).map((i) => ({ key: key(), name: i.name, description: i.description || "", qty: i.qty, price: fromCents(i.unit_cents, cur), product_id: i.product_id, hsn_sac: i.hsn_sac, gst_rate: i.gst_rate }));

/** A copy of `items` with entry `from` moved to `to` (the same list when there is nowhere to go). */
export function moveItem(items, from, to) {
  if (to < 0 || to >= items.length || from === to) return items;
  const next = [...items];
  next.splice(to, 0, next.splice(from, 1)[0]);
  return next;
}

/* ---- documents --------------------------------------------------------------------------------------------------- */

const addDays = (ymd, days) => new Date(Date.parse(`${ymd}T00:00:00Z`) + days * 86400000).toISOString().slice(0, 10);

/** An empty form. Invoices are due after the account's payment terms (the server applies the same default). */
export function blankDoc(kind, settings, { today, title = "" }) {
  const terms = settings?.payment_terms_days;
  return {
    customer_name: "", customer_email: "", customer_phone: "", contact_id: null, title,
    issue_date: kind === "invoice" ? today : "", due_date: kind === "invoice" ? addDays(today, terms !== "" && terms != null && Number.isFinite(Number(terms)) ? Number(terms) : 7) : "", expires_on: "",
    discount_percent: 0, tax_rate_id: settings?.default_tax_rate_id || null, tax_percent: 0, coupon_code: "", notes: "", terms: "", items: [blankItem()], recurring: null,
    customer_gstin: "", customer_state_code: "", customer_country: "", customer_address: "", customer_abroad: false, currency: settings?.currency || "usd",
  };
}

/** A stored document as a form; `keepKeys`: the form it was saved from (its rows keep their place on screen). */
export function docForEdit(d, keepKeys = null) {
  const items = fromApiItems(d.items, d.currency || "usd");
  return {
    ...d, items: items.map((it, k) => ({ ...it, key: keepKeys?.items[k]?.key || it.key })),
    // a flat tax (no saved rate) only: a saved rate's percent always comes from Settings
    tax_percent: d.tax_rate_id || d.gst ? 0 : Number(d.tax_percent) || 0,
    recurring: d.recurring ? { ...d.recurring, enabled: true, end_date: d.recurring.end_date || "" } : null,
    customer_abroad: Boolean(d.customer_country && d.customer_country !== "IN"),
  };
}

/** What payHub("save" / "preview") takes. */
export function saveInput(kind, e, { gst = null, currency = "usd" } = {}) {
  const buyer = buyerOf(e);
  return {
    customer_name: e.customer_name, customer_email: e.customer_email || "", customer_phone: e.customer_phone || "", contact_id: e.contact_id || null, customer_address: e.customer_address || "",
    title: e.title, items: toApiItems(e.items, currency, gst), discount_percent: Number(e.discount_percent || 0), tax_rate_id: gst ? null : e.tax_rate_id || null,
    ...(!gst && !e.tax_rate_id && Number(e.tax_percent) > 0 ? { tax_percent: Number(e.tax_percent) } : {}),
    coupon_code: String(e.coupon_code || "").trim() || null, notes: e.notes || "", terms: e.terms || "",
    ...(gst ? { customer_gstin: buyer.gstin, customer_state_code: buyer.state_code, customer_country: buyer.country } : {}),
    ...(kind === "invoice"
      ? { due_date: e.due_date || null, ...(e.recurring?.enabled ? { recurring: e.recurring } : { issue_date: e.issue_date || null, recurring: null }) }
      : { expires_on: e.expires_on || null }),
  };
}

/** Can this document still be changed? (the server's rule, service.js save) */
export const canEditDoc = (kind, d) => !d?.id || (kind === "invoice"
  ? ["draft", "sent", "recurring"].includes(d.status) && !(d.gst && d.number)
  : ["draft", "sent", "declined", "expired"].includes(d.status));

/**
 * What stops the totals from being worked out: [{ code: qty | price | discount, n? }] (n = line number). With `save`
 * also what the server would refuse on saving: customer, name, hsn, gstin.
 */
export function docProblems(e, { gst = null, currency = "usd", save = false } = {}) {
  const out = [];
  if (save && !String(e.customer_name || "").trim()) out.push({ code: "customer" });
  if (save && gst && gstinProblem(e.customer_gstin)) out.push({ code: "gstin" });
  e.items.forEach((i, k) => {
    const n = k + 1;
    if (save && !String(i.name || "").trim()) out.push({ code: "name", n });
    const qty = toQty(i.qty);
    if (!(qty >= 1 && qty <= MAX_QTY)) out.push({ code: "qty", n });
    const price = toCents(i.price, currency);
    if (!(price >= 0 && price <= MAX_PRICE_MINOR)) out.push({ code: "price", n });
    if (save && gst && !/^(|\d{4}|\d{6}|\d{8})$/.test(String(i.hsn_sac ?? gst.default_sac ?? "").trim())) out.push({ code: "hsn", n });
  });
  const disc = Number(e.discount_percent || 0);
  if (!(disc >= 0 && disc <= 100)) out.push({ code: "discount" });
  return out;
}

/* ---- totals ------------------------------------------------------------------------------------------------------ */

const couponOff = (coupon, amount) => {
  if (!coupon || !(amount > 0)) return 0;
  if (coupon.type === "percent") return Math.min(Math.round(amount * (Number(coupon.value) / 100)), amount);
  return Math.min(Math.round(Number(coupon.value) || 0), amount);
};

/** Subtotal, less the discount and the coupon, plus tax (GST: per line). `coupon`: { type, value }, checked by the server. */
export function documentTotals(e, { taxRates = [], currency = "usd", gst = null, coupon = null } = {}) {
  const items = toApiItems(e.items, currency, gst).map((i) => ({ ...i, qty: i.qty || 0, unit_cents: i.unit_cents || 0 }));
  const sub = items.reduce((s, i) => s + i.qty * i.unit_cents, 0);
  const manual = Math.round(sub * (Number(e.discount_percent || 0) / 100));
  const couponCents = couponOff(coupon, sub - manual);
  const disc = manual + couponCents;
  if (gst) return { ...previewGst(items, { kind: taxKind(gst, buyerOf(e)), discount: disc }), coupon: couponCents, gst: true };
  const rate = e.tax_rate_id ? taxRates.find((r) => r.id === e.tax_rate_id) : Number(e.tax_percent) > 0 ? { name: "", percent: Number(e.tax_percent) } : null;
  const tax = Math.round((sub - disc) * ((rate ? rate.percent : 0) / 100));
  return { sub, disc, coupon: couponCents, tax, total: sub - disc + tax, rate };
}

/** The same shape from the server's preview of the document (it is what a save would store). */
export function totalsFromView(v) {
  const g = v.gst;
  const base = { sub: v.subtotal_cents, disc: v.discount_cents || 0, coupon: v.coupon?.discount_cents || 0, tax: v.tax_cents || 0, total: v.total_cents };
  return g
    ? { ...base, gst: true, kind: g.tax, taxable: g.totals.taxable_minor, cgst: g.totals.cgst_minor, sgst: g.totals.sgst_minor, igst: g.totals.igst_minor }
    : base;
}

/* ---- templates ---------------------------------------------------------------------------------------------------- */

/** A saved template (records collection InvoiceTemplate): everything but the customer, the dates and the number. */
export const templateOf = (kind, name, e, { gst = null, currency = "usd" } = {}) => ({
  kind, name: name.trim(), title: e.title || "", items: toApiItems(e.items, currency, gst), discount_percent: Number(e.discount_percent || 0), tax_rate_id: gst ? null : e.tax_rate_id || null,
  notes: e.notes || "", terms: e.terms || "", currency,
});

/** The form with a template's contents; the customer and the dates stay. A tax rate that is gone is left out. */
export const withTemplate = (e, tpl, { taxRates = [], currency = "usd" } = {}) => ({
  ...e, title: tpl.title || e.title, items: tpl.items?.length ? fromApiItems(tpl.items, currency) : e.items, discount_percent: tpl.discount_percent || 0,
  tax_rate_id: taxRates.some((r) => r.id === tpl.tax_rate_id) ? tpl.tax_rate_id : null, tax_percent: 0, notes: tpl.notes || "", terms: tpl.terms || "",
});
