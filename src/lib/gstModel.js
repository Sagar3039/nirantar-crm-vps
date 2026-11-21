/**
 * GST in the browser: state list, GSTIN check, and the live totals preview of invoice / estimate / payment-link
 * forms. The server (functions/src/billing/gst.js) is the source of truth and recomputes everything on save; this
 * mirrors its arithmetic (per line, half-up to the paisa, CGST = SGST = half the rate) so the preview matches.
 * Pure: no DOM, importable from Node tests.
 */

export const STATES = Object.freeze({
  "01": "Jammu and Kashmir", "02": "Himachal Pradesh", "03": "Punjab", "04": "Chandigarh", "05": "Uttarakhand",
  "06": "Haryana", "07": "Delhi", "08": "Rajasthan", "09": "Uttar Pradesh", "10": "Bihar", "11": "Sikkim",
  "12": "Arunachal Pradesh", "13": "Nagaland", "14": "Manipur", "15": "Mizoram", "16": "Tripura", "17": "Meghalaya",
  "18": "Assam", "19": "West Bengal", "20": "Jharkhand", "21": "Odisha", "22": "Chhattisgarh", "23": "Madhya Pradesh",
  "24": "Gujarat", "25": "Daman and Diu", "26": "Dadra and Nagar Haveli and Daman and Diu", "27": "Maharashtra",
  "29": "Karnataka", "30": "Goa", "31": "Lakshadweep", "32": "Kerala", "33": "Tamil Nadu", "34": "Puducherry",
  "35": "Andaman and Nicobar Islands", "36": "Telangana", "37": "Andhra Pradesh", "38": "Ladakh", "97": "Other Territory",
});
/** [code, name] sorted by name, for state pickers. */
export const STATE_OPTIONS = Object.entries(STATES).sort((a, b) => a[1].localeCompare(b[1]));
export const GST_RATES = Object.freeze([0, 5, 12, 18, 28, 40]);
export const DEFAULT_GST_RATE = 18;
/** Currencies the Payments module invoices in. */
export const CURRENCIES = Object.freeze([
  ["inr", "Indian rupee (INR)"], ["usd", "US dollar (USD)"], ["eur", "Euro (EUR)"], ["gbp", "British pound (GBP)"],
  ["aud", "Australian dollar (AUD)"], ["cad", "Canadian dollar (CAD)"], ["sgd", "Singapore dollar (SGD)"], ["aed", "UAE dirham (AED)"],
]);

const CHARS = "0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZ";
const GSTIN_RE = /^[0-9]{2}[A-Z]{5}[0-9]{4}[A-Z][1-9A-Z]Z[0-9A-Z]$/;

/** GSTN's mod-36 check character for the first 14 characters of a GSTIN. */
export function gstinCheckChar(first14) {
  let sum = 0;
  for (let i = 0; i < 14; i++) {
    const v = CHARS.indexOf(first14[i]);
    if (v < 0) return null;
    const p = v * (i % 2 === 0 ? 1 : 2);
    sum += Math.floor(p / 36) + (p % 36);
  }
  return CHARS[(36 - (sum % 36)) % 36];
}

/** "" (empty is fine) or the plain-language problem with a GSTIN; the same checks as the server. */
export function gstinProblem(value) {
  const g = String(value ?? "").replace(/\s+/g, "").toUpperCase();
  if (!g) return "";
  if (g.length !== 15) return "A GSTIN has 15 characters.";
  if (!GSTIN_RE.test(g)) return "This GSTIN is not in the right format (for example 27AAPFU0939F1ZV).";
  if (!STATES[g.slice(0, 2)]) return `The GSTIN starts with ${g.slice(0, 2)}, which is not an Indian state code.`;
  if (gstinCheckChar(g.slice(0, 14)) !== g[14]) return "This GSTIN has a typo: its last character does not match the rest.";
  return "";
}

/** The state code inside a valid GSTIN, else "". */
export const gstinState = (value) => {
  const g = String(value ?? "").replace(/\s+/g, "").toUpperCase();
  return g && !gstinProblem(g) ? g.slice(0, 2) : "";
};

export const stateLabel = (code) => (STATES[code] ? `${code}-${STATES[code]}` : "");

/** Which tax applies: "cgst_sgst" (same state), "igst" (other state), "zero_rated" / "igst" (export), "none". */
export function taxKind(seller, buyer = {}) {
  if (!seller || seller.registration !== "regular") return "none";
  const country = String(buyer.country || "IN").toUpperCase();
  if (country !== "IN") return seller.export_with_igst ? "igst" : "zero_rated";
  const pos = gstinState(buyer.gstin) || buyer.state_code || seller.state_code;
  return pos === seller.state_code ? "cgst_sgst" : "igst";
}

/** Splits `total` over `weights` in proportion, largest remainder first (integers that add up to `total`). */
export function allocate(total, weights) {
  const t = Math.round(Number(total) || 0);
  const w = weights.map((x) => Math.max(Number(x) || 0, 0));
  const sum = w.reduce((a, b) => a + b, 0);
  if (!w.length) return [];
  if (sum <= 0) return w.map((_, i) => (i === 0 ? t : 0));
  const raw = w.map((x) => (t * x) / sum);
  const out = raw.map(Math.floor);
  let left = t - out.reduce((a, b) => a + b, 0);
  const order = raw.map((r, i) => [r - Math.floor(r), i]).sort((a, b) => b[0] - a[0] || a[1] - b[1]);
  for (let k = 0; left > 0 && k < order.length; k++, left--) out[order[k][1]]++;
  return out;
}

const pct = (minor, bp) => Math.floor((minor * bp + 5000) / 10000);

/**
 * Preview totals of a GST document. `items`: [{ qty, unit_cents, gst_rate }]; `discount`: minor units off the whole
 * document (spread over the lines). Returns { sub, disc, taxable, cgst, sgst, igst, tax, total, kind }.
 */
export function previewGst(items, { kind, discount = 0 }) {
  const gross = items.map((i) => Math.round(Number(i.qty) || 0) * Math.round(Number(i.unit_cents) || 0));
  const sub = gross.reduce((a, b) => a + b, 0);
  const disc = allocate(Math.min(Math.max(Math.round(discount), 0), sub), gross);
  let cgst = 0;
  let sgst = 0;
  let igst = 0;
  items.forEach((it, k) => {
    const taxable = gross[k] - disc[k];
    const bp = Math.round((kind === "none" ? 0 : Number(it.gst_rate) || 0) * 100);
    if (kind === "cgst_sgst") { const half = pct(taxable, bp / 2); cgst += half; sgst += half; }
    else if (kind === "igst") igst += pct(taxable, bp);
  });
  const taxable = sub - disc.reduce((a, b) => a + b, 0);
  const tax = cgst + sgst + igst;
  return { sub, disc: sub - taxable, taxable, cgst, sgst, igst, tax, total: taxable + tax, kind };
}

/** "26-27" financial year of a YYYY-MM-DD date (April to March). */
export function financialYearShort(ymd) {
  const m = /^(\d{4})-(\d{2})/.exec(String(ymd || ""));
  if (!m) return "";
  const start = Number(m[2]) >= 4 ? Number(m[1]) : Number(m[1]) - 1;
  return `${String(start % 100).padStart(2, "0")}-${String((start + 1) % 100).padStart(2, "0")}`;
}

/** First and last day (YYYY-MM-DD) of the month before `ymd`: the default GSTR-1 period. */
export function previousMonth(ymd) {
  const [y, m] = String(ymd).split("-").map(Number);
  const first = new Date(Date.UTC(y, m - 2, 1));
  const last = new Date(Date.UTC(y, m - 1, 0));
  return { from: first.toISOString().slice(0, 10), to: last.toISOString().slice(0, 10) };
}
