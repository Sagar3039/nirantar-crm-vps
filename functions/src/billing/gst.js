/**
 * Indian GST for invoices and credit notes (backlog P6-2, P6-3, P5-1 credit notes). Pure: no Firestore, no network.
 * Used by the Payments module (billing/payments.js: sub-account -> its customers) and by platform billing
 * (billing/service.js: platform -> agency, agency -> SaaS client). Not legal or tax advice: the choices a CA should
 * confirm are listed in docs/billing/README.md ("GST invoicing").
 *
 * Money is always integer minor units (paise). Rates are whole or half percents (GST_RATES); tax is computed per line
 * and rounded half-up to the paisa, and the document totals are the sums of the lines (CGST and SGST each at half the
 * rate, rounded separately, so they are always equal on a line).
 *
 * Seller profile (cleanSellerProfile):
 *   { registration: "regular" | "composition" | "unregistered", gstin, legal_name, trade_name, pan,
 *     address: { line1, line2, city, postal_code }, state_code, default_sac, default_gst_rate,
 *     invoice_prefix, credit_note_prefix, lut_arn, export_with_igst }
 *   "regular"          -> tax invoices with CGST + SGST (same state) or IGST (other state / export with IGST)
 *   "composition"      -> bill of supply, no tax charged, "composition taxable person" declaration
 *   "unregistered"     -> bill of supply / invoice without GST, no tax charged
 * Buyer (cleanBuyer): { name, gstin, state_code, country (ISO 3166 alpha-2, default IN), address }
 *
 * Supply (supplyFor): who pays which tax.
 *   tax: "cgst_sgst" (intra-state) | "igst" (inter-state, or export with IGST) | "zero_rated" (export under LUT) | "none"
 *   doc_type: "tax_invoice" | "bill_of_supply"; b2b: the buyer has a GSTIN; place_of_supply: { code, name }.
 */

// ------------------------------------------------------------------ reference data ----
/** GST state / UT codes (first two characters of a GSTIN; "place of supply" codes in returns). */
const STATES = Object.freeze({
  "01": "Jammu and Kashmir", "02": "Himachal Pradesh", "03": "Punjab", "04": "Chandigarh", "05": "Uttarakhand",
  "06": "Haryana", "07": "Delhi", "08": "Rajasthan", "09": "Uttar Pradesh", "10": "Bihar", "11": "Sikkim",
  "12": "Arunachal Pradesh", "13": "Nagaland", "14": "Manipur", "15": "Mizoram", "16": "Tripura", "17": "Meghalaya",
  "18": "Assam", "19": "West Bengal", "20": "Jharkhand", "21": "Odisha", "22": "Chhattisgarh", "23": "Madhya Pradesh",
  "24": "Gujarat", "25": "Daman and Diu", "26": "Dadra and Nagar Haveli and Daman and Diu", "27": "Maharashtra",
  "29": "Karnataka", "30": "Goa", "31": "Lakshadweep", "32": "Kerala", "33": "Tamil Nadu", "34": "Puducherry",
  "35": "Andaman and Nicobar Islands", "36": "Telangana", "37": "Andhra Pradesh", "38": "Ladakh", "97": "Other Territory",
});
/** Place of supply for a supply outside India (GSTR-1 uses 96 "Other Countries"). */
const FOREIGN_POS = Object.freeze({ code: "96", name: "Other Countries" });

/** GST rates (percent). 40% is the post-September-2025 slab; 12% and 28% remain for older / specific items. */
const GST_RATES = Object.freeze([0, 5, 12, 18, 28, 40]);
const DEFAULT_GST_RATE = 18;

/**
 * Default SAC for the platform's own supply (CRM software used online, billed as a subscription and as prepaid usage):
 * 998315 "Hosting and information technology (IT) infrastructure provisioning services", whose explanatory note covers
 * application hosting and application service provisioning (SaaS). 998314 is IT design and development (custom
 * software work) and 998316 is IT infrastructure and network management (running a customer's own systems); neither
 * describes access to a hosted application. The owner's CA must confirm (india-payments-tax-memo.md section 3).
 */
const DEFAULT_SAC = "998315";
/** Registration types. */
const REGISTRATIONS = Object.freeze(["regular", "composition", "unregistered"]);

// ------------------------------------------------------------------ identifiers ----
const GSTIN_CHARS = "0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZ";
const GSTIN_RE = /^[0-9]{2}[A-Z]{5}[0-9]{4}[A-Z][1-9A-Z]Z[0-9A-Z]$/;
const PAN_RE = /^[A-Z]{5}[0-9]{4}[A-Z]$/;
/** 4th character of a PAN: the holder type (person, company, HUF, firm, AOP, trust, BOI, local authority, AJP, government). */
const PAN_TYPES = "PCHFATBLJG";

/** The GSTIN check character for its first 14 characters (GSTN's mod-36 algorithm). */
function gstinCheckChar(first14) {
  let sum = 0;
  for (let i = 0; i < 14; i++) {
    const v = GSTIN_CHARS.indexOf(first14[i]);
    if (v < 0) return null;
    const p = v * (i % 2 === 0 ? 1 : 2);
    sum += Math.floor(p / 36) + (p % 36);
  }
  return GSTIN_CHARS[(36 - (sum % 36)) % 36];
}

/** Upper-case, no spaces. */
const normId = (v) => String(v ?? "").replace(/\s+/g, "").toUpperCase();

/**
 * Validates a GSTIN: shape (state code, PAN, entity number, "Z", check character), a known state code and the check
 * character. Returns { ok: true, gstin, state_code, pan } or { ok: false, error } (plain-language error).
 */
function validateGstin(value) {
  const g = normId(value);
  if (!g) return { ok: false, error: "Enter a GSTIN." };
  if (g.length !== 15) return { ok: false, error: "A GSTIN has 15 characters." };
  if (!GSTIN_RE.test(g)) return { ok: false, error: "This GSTIN is not in the right format (for example 27AAPFU0939F1ZV)." };
  if (!STATES[g.slice(0, 2)]) return { ok: false, error: `The GSTIN starts with ${g.slice(0, 2)}, which is not an Indian state code.` };
  if (gstinCheckChar(g.slice(0, 14)) !== g[14]) return { ok: false, error: "This GSTIN has a typo: its last character does not match the rest." };
  return { ok: true, gstin: g, state_code: g.slice(0, 2), pan: g.slice(2, 12) };
}

function validatePan(value) {
  const p = normId(value);
  if (!p) return { ok: false, error: "Enter a PAN." };
  if (!PAN_RE.test(p) || !PAN_TYPES.includes(p[3])) return { ok: false, error: "This PAN is not in the right format (for example AAPFU0939F)." };
  return { ok: true, pan: p };
}

/** HSN (goods) or SAC (services) code: 4, 6 or 8 digits. Empty is allowed (returns ""). */
function cleanHsnSac(value) {
  const s = String(value ?? "").replace(/\s+/g, "");
  if (!s) return "";
  if (!/^(\d{4}|\d{6}|\d{8})$/.test(s)) throw new GstError("An HSN / SAC code has 4, 6 or 8 digits.");
  return s;
}

/** A GST rate from GST_RATES (as a number), or throws. */
function cleanRate(value, fallback = DEFAULT_GST_RATE) {
  if (value === undefined || value === null || value === "") return fallback;
  const n = Number(value);
  if (!GST_RATES.includes(n)) throw new GstError(`GST rate must be one of ${GST_RATES.join(", ")}%.`);
  return n;
}

const stateName = (code) => STATES[String(code || "")] || "";
/** "27" -> "27-Maharashtra" (the GSTR-1 place-of-supply format). */
const posLabel = (code) => (STATES[code] ? `${code}-${STATES[code]}` : code === FOREIGN_POS.code ? `${code}-${FOREIGN_POS.name}` : "");

class GstError extends Error {
  constructor(message) {
    super(message);
    this.name = "GstError";
    this.code = "invalid-argument";
  }
}

// ------------------------------------------------------------------ dates & numbering ----
const IST_OFFSET_MS = 330 * 60 * 1000;
/** Calendar date in India (YYYY-MM-DD) for epoch ms: invoice dates and financial years follow IST. */
const istDate = (ms) => new Date(Number(ms) + IST_OFFSET_MS).toISOString().slice(0, 10);

/** Financial year (April-March) of a YYYY-MM-DD date: { start: 2026, label: "2026-27", short: "26-27" }. */
function financialYear(ymd) {
  const m = /^(\d{4})-(\d{2})-\d{2}$/.exec(String(ymd || ""));
  if (!m) throw new GstError("Invalid date.");
  const y = Number(m[1]);
  const start = Number(m[2]) >= 4 ? y : y - 1;
  const end2 = String((start + 1) % 100).padStart(2, "0");
  return { start, label: `${start}-${end2}`, short: `${String(start % 100).padStart(2, "0")}-${end2}` };
}

/** Rule 46(b): at most 16 characters, letters, digits, "-" and "/". */
const MAX_DOC_NUMBER = 16;
const MAX_PREFIX = 5;
/** A document-series prefix: upper case letters / digits / "-", 1 to 5 characters, or throws. */
function cleanPrefix(value, fallback) {
  const p = String(value ?? "").trim().toUpperCase().replace(/[^A-Z0-9-]/g, "");
  if (!p) return fallback;
  if (p.length > MAX_PREFIX) throw new GstError(`A number prefix can have at most ${MAX_PREFIX} characters, so the full number fits the 16-character limit.`);
  return p;
}

/** "INV", FY "26-27", 42 -> "INV/26-27/0042". Throws if it would pass 16 characters. */
function formatDocNumber(prefix, fyShort, seq) {
  const n = Math.round(Number(seq));
  if (!(n >= 1)) throw new GstError("Invalid document sequence.");
  const out = `${prefix}/${fyShort}/${String(n).padStart(4, "0")}`;
  if (out.length > MAX_DOC_NUMBER) throw new GstError(`Document number ${out} is longer than 16 characters. Use a shorter prefix.`);
  return out;
}

// ------------------------------------------------------------------ profiles ----
const s = (v, n = 200) => String(v ?? "").trim().slice(0, n);

/**
 * Validates a seller's GST profile (platform tax profile, agency billing details, Payments settings). Returns the
 * stored shape. A "regular" seller needs a valid GSTIN, a legal name and a state (from the GSTIN); the others need a
 * state (place of supply rules still apply to them for the documents' wording).
 */
function cleanSellerProfile(input = {}, { requireAddress = false } = {}) {
  const registration = REGISTRATIONS.includes(input.registration) ? input.registration : "regular";
  const out = {
    registration, gstin: "", legal_name: s(input.legal_name, 120), trade_name: s(input.trade_name, 120), pan: "",
    address: { line1: s(input.address?.line1, 160), line2: s(input.address?.line2, 160), city: s(input.address?.city, 80), postal_code: s(input.address?.postal_code, 12) },
    state_code: "", default_sac: DEFAULT_SAC, default_gst_rate: DEFAULT_GST_RATE,
    invoice_prefix: cleanPrefix(input.invoice_prefix, "INV"), credit_note_prefix: cleanPrefix(input.credit_note_prefix, "CN"),
    lut_arn: s(input.lut_arn, 40).toUpperCase(), export_with_igst: input.export_with_igst === true,
  };
  if (out.invoice_prefix === out.credit_note_prefix) throw new GstError("Invoices and credit notes need different number prefixes.");
  if (input.default_sac !== undefined) out.default_sac = cleanHsnSac(input.default_sac);
  if (input.default_gst_rate !== undefined) out.default_gst_rate = cleanRate(input.default_gst_rate);
  if (input.gstin) {
    const g = validateGstin(input.gstin);
    if (!g.ok) throw new GstError(g.error);
    out.gstin = g.gstin;
    out.state_code = g.state_code;
    out.pan = g.pan;
  }
  if (!out.gstin && registration === "regular") throw new GstError("A GST-registered business needs its GSTIN.");
  if (!out.gstin && registration === "composition") throw new GstError("A composition taxpayer still has a GSTIN: enter it.");
  if (input.pan && !out.pan) {
    const p = validatePan(input.pan);
    if (!p.ok) throw new GstError(p.error);
    out.pan = p.pan;
  } else if (input.pan && normId(input.pan) !== out.pan) {
    throw new GstError("The PAN does not match the PAN inside the GSTIN.");
  }
  const st = String(input.state_code ?? "").padStart(input.state_code ? 2 : 0, "0");
  if (!out.state_code) {
    if (!STATES[st]) throw new GstError("Pick the state the business is registered in.");
    out.state_code = st;
  } else if (input.state_code && st !== out.state_code) {
    throw new GstError(`The GSTIN is registered in ${stateName(out.state_code)}, not ${stateName(st) || "the state picked"}.`);
  }
  if (registration === "regular" && !out.legal_name) throw new GstError("Enter the legal name exactly as on the GST registration.");
  if (requireAddress && !out.address.line1) throw new GstError("Enter the registered address.");
  return out;
}

/** Is this a usable GST seller profile (anything filled in by cleanSellerProfile)? */
const isGstSeller = (p) => Boolean(p && REGISTRATIONS.includes(p.registration) && STATES[p.state_code]);

/**
 * The buyer of a document. `country` is an ISO alpha-2 code (IN when empty); a GSTIN, when given, must be valid and
 * fixes the state. Throws on an invalid GSTIN or state.
 */
function cleanBuyer(input = {}) {
  const country = (s(input.country, 2).toUpperCase() || "IN");
  if (!/^[A-Z]{2}$/.test(country)) throw new GstError("Country must be a 2-letter code, for example IN.");
  const out = { name: s(input.name, 120), gstin: "", state_code: "", country, address: s(input.address, 300) };
  if (country !== "IN") return out;
  if (input.gstin) {
    const g = validateGstin(input.gstin);
    if (!g.ok) throw new GstError(`Customer GSTIN: ${g.error}`);
    out.gstin = g.gstin;
    out.state_code = g.state_code;
  }
  const st = input.state_code ? String(input.state_code).padStart(2, "0") : "";
  if (st && !STATES[st]) throw new GstError("Pick the customer's state from the list.");
  if (st && out.state_code && st !== out.state_code) throw new GstError(`The customer's GSTIN is registered in ${stateName(out.state_code)}, not ${stateName(st)}.`);
  if (!out.state_code) out.state_code = st;
  return out;
}

/**
 * Who pays which tax for a supply from `seller` to `buyer`.
 * Place of supply for services (IGST Act s.12(2)): the recipient's location when known (GSTIN state, else the billing
 * state); otherwise the supplier's location. Recipient outside India: export (s.2(6)) - zero-rated under LUT, or with
 * IGST when the seller chose to pay it and claim a refund.
 */
function supplyFor(seller, buyer = {}) {
  const b = buyer || {};
  const regular = seller.registration === "regular";
  const docType = regular ? "tax_invoice" : "bill_of_supply";
  const country = String(b.country || "IN").toUpperCase();
  if (country !== "IN") {
    const tax = !regular ? "none" : seller.export_with_igst ? "igst" : "zero_rated";
    return { tax, doc_type: docType, b2b: false, export: true, country, place_of_supply: { ...FOREIGN_POS }, seller_state_code: seller.state_code, reverse_charge: false };
  }
  const pos = (b.gstin ? String(b.gstin).slice(0, 2) : "") || b.state_code || seller.state_code;
  const tax = !regular ? "none" : pos === seller.state_code ? "cgst_sgst" : "igst";
  return { tax, doc_type: docType, b2b: Boolean(b.gstin), export: false, country, place_of_supply: { code: pos, name: stateName(pos) }, seller_state_code: seller.state_code, reverse_charge: false };
}

// ------------------------------------------------------------------ computation ----
/** Half-up rounding of a non-negative integer * basis points / 10,000. */
const pct = (minor, bp) => Math.floor((minor * bp + 5000) / 10000);

/**
 * Splits `total` (integer) over `weights` in proportion, largest remainder first, so the parts are integers that add up
 * to `total` exactly. Zero weights get nothing (unless every weight is zero: then it goes to the first).
 */
function allocate(total, weights) {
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

/**
 * Per-line GST for a document. `lines`: [{ name, hsn_sac, qty, unit_minor, gst_rate }] (pre-tax prices);
 * `discountMinor`: a document-level discount, spread over the lines in proportion to their value (it lowers the taxable
 * value, s.15(3)(a)). Returns { lines, totals } where every line has gross / discount / taxable / cgst / sgst / igst /
 * tax / total in minor units and the totals are their sums.
 */
function computeLines(lines, supply, { discountMinor = 0 } = {}) {
  const gross = lines.map((l) => Math.round(Number(l.qty) || 0) * Math.round(Number(l.unit_minor) || 0));
  const grossTotal = gross.reduce((a, b) => a + b, 0);
  const disc = allocate(Math.min(Math.max(Math.round(Number(discountMinor) || 0), 0), grossTotal), gross);
  const out = lines.map((l, i) => {
    const rate = supply.tax === "none" ? 0 : Number(l.gst_rate) || 0;
    const taxable = gross[i] - disc[i];
    const bp = Math.round(rate * 100);
    let cgst = 0;
    let sgst = 0;
    let igst = 0;
    if (supply.tax === "cgst_sgst") { cgst = pct(taxable, bp / 2); sgst = cgst; }
    else if (supply.tax === "igst") igst = pct(taxable, bp);
    const tax = cgst + sgst + igst;
    return {
      name: l.name, description: l.description || "", hsn_sac: l.hsn_sac || "", qty: Math.round(Number(l.qty) || 0), unit_minor: Math.round(Number(l.unit_minor) || 0),
      gst_rate: rate, gross_minor: gross[i], discount_minor: disc[i], taxable_minor: taxable, cgst_minor: cgst, sgst_minor: sgst, igst_minor: igst,
      tax_minor: tax, total_minor: taxable + tax,
    };
  });
  return { lines: out, totals: sumLines(out) };
}

const TOTAL_KEYS = ["gross_minor", "discount_minor", "taxable_minor", "cgst_minor", "sgst_minor", "igst_minor", "tax_minor", "total_minor"];
function sumLines(lines) {
  const t = Object.fromEntries(TOTAL_KEYS.map((k) => [k, 0]));
  for (const l of lines) for (const k of TOTAL_KEYS) t[k] += Number(l[k]) || 0;
  return t;
}

/** Tax per rate (and per HSN/SAC) for the summary table on a document. */
function rateSummary(lines) {
  const by = new Map();
  for (const l of lines) {
    const key = `${l.hsn_sac || ""}|${l.gst_rate}`;
    const cur = by.get(key) || { hsn_sac: l.hsn_sac || "", gst_rate: l.gst_rate, taxable_minor: 0, cgst_minor: 0, sgst_minor: 0, igst_minor: 0, tax_minor: 0 };
    for (const k of ["taxable_minor", "cgst_minor", "sgst_minor", "igst_minor", "tax_minor"]) cur[k] += Number(l[k]) || 0;
    by.set(key, cur);
  }
  return [...by.values()];
}

/** The words printed on a document for its kind of supply. */
function docTitle(gst, kind = "invoice") {
  if (kind === "credit_note") return "Credit Note";
  if (kind === "estimate") return "Estimate";
  return gst?.supply?.doc_type === "bill_of_supply" ? "Bill of Supply" : "Tax Invoice";
}

/** Notes required on the document (LUT, composition, export, reverse charge). */
function docNotes(gst) {
  const out = [];
  if (!gst?.supply) return out;
  const { supply, seller } = gst;
  if (seller?.registration === "composition") out.push("Composition taxable person, not eligible to collect tax on supplies.");
  if (seller?.registration === "unregistered") out.push("Supplier not registered under GST: no GST is charged.");
  if (supply.export && supply.tax === "zero_rated") out.push(`Supply meant for export under bond or letter of undertaking without payment of integrated tax${seller?.lut_arn ? ` (LUT ARN ${seller.lut_arn})` : ""}.`);
  if (supply.export && supply.tax === "igst") out.push("Supply meant for export on payment of integrated tax.");
  out.push(`Tax payable on reverse charge: ${supply.reverse_charge ? "Yes" : "No"}.`);
  return out;
}

/**
 * Recomputes a stored GST block with another document-level discount (a coupon typed on a payment link) or buyer.
 * Rates and HSN/SAC come from the stored lines; a bill of supply stays one.
 */
function recompute(stored, { discountMinor = 0, buyer = null } = {}) {
  const lines = (stored.lines || []).map((l) => ({ name: l.name, description: l.description || "", hsn_sac: l.hsn_sac, qty: l.qty, unit_minor: l.unit_minor, gst_rate: l.gst_rate }));
  return buildGst({ seller: stored.seller, buyer: buyer || stored.buyer, lines, discountMinor });
}

/**
 * The GST block stored on a document: what was supplied, by whom, to whom, and the tax per line.
 * `seller`: a cleanSellerProfile() result (+ optional name/email/phone for printing); `buyer`: cleanBuyer().
 */
function buildGst({ seller, buyer, lines, discountMinor = 0 }) {
  const supply = supplyFor(seller, buyer);
  const computed = computeLines(lines, supply, { discountMinor });
  return {
    version: 1,
    supply,
    seller: {
      registration: seller.registration, gstin: seller.gstin || "", legal_name: seller.legal_name || "", trade_name: seller.trade_name || "",
      pan: seller.pan || "", state_code: seller.state_code, address: seller.address || null, lut_arn: seller.lut_arn || "",
      export_with_igst: Boolean(seller.export_with_igst),
      ...(seller.name ? { name: String(seller.name).slice(0, 120) } : {}), ...(seller.email ? { email: String(seller.email).slice(0, 200) } : {}),
      ...(seller.phone ? { phone: String(seller.phone).slice(0, 40) } : {}),
    },
    buyer: { name: buyer?.name || "", gstin: buyer?.gstin || "", state_code: buyer?.state_code || "", country: buyer?.country || "IN", address: buyer?.address || "" },
    lines: computed.lines,
    totals: computed.totals,
  };
}

// ------------------------------------------------------------------ credit notes ----
const COMPONENTS = ["taxable_minor", "cgst_minor", "sgst_minor", "igst_minor"];

/**
 * The lines of a credit note for `amountMinor` (tax included) against a document whose GST lines are `lines`, given
 * what earlier credit notes already took (`credited`: per line { taxable_minor, cgst_minor, sgst_minor, igst_minor }).
 * The amount is spread over the lines in proportion to what is left on each; on each line it is split back into
 * taxable value and tax in the line's own proportions (an intra-state line keeps CGST and SGST within a paisa of each
 * other). Crediting exactly what is left takes every remaining paisa, so the notes always add up to the document.
 * Returns { lines, totals, credited } (`credited`: the new running totals per line).
 */
function creditLines(lines, credited, amountMinor) {
  const prev = lines.map((_, i) => ({ taxable_minor: 0, cgst_minor: 0, sgst_minor: 0, igst_minor: 0, ...(credited?.[i] || {}) }));
  const left = lines.map((l, i) => Object.fromEntries(COMPONENTS.map((k) => [k, Math.max((Number(l[k]) || 0) - (Number(prev[i][k]) || 0), 0)])));
  const leftTotal = left.map((c) => COMPONENTS.reduce((a, k) => a + c[k], 0));
  const room = leftTotal.reduce((a, b) => a + b, 0);
  const amount = Math.round(Number(amountMinor) || 0);
  if (!(amount > 0)) throw new GstError("A credit note needs an amount above zero.");
  if (amount > room) throw new GstError("The credit note is larger than what is left on the invoice.");
  const perLine = amount === room ? leftTotal : allocate(amount, leftTotal);
  const out = lines.map((l, i) => {
    const c = perLine[i];
    let part;
    if (c === leftTotal[i]) part = { ...left[i] };
    else if (c === 0) part = { taxable_minor: 0, cgst_minor: 0, sgst_minor: 0, igst_minor: 0 };
    else {
      const taxLeft = left[i].cgst_minor + left[i].sgst_minor + left[i].igst_minor;
      const tax = Math.min(Math.round((c * taxLeft) / leftTotal[i]), taxLeft);
      let cgst = 0;
      let sgst = 0;
      let igst = 0;
      if (left[i].igst_minor > 0) igst = tax;
      else if (tax > 0) { cgst = Math.min(Math.ceil(tax / 2), left[i].cgst_minor); sgst = tax - cgst; }
      part = { taxable_minor: c - tax, cgst_minor: cgst, sgst_minor: sgst, igst_minor: igst };
    }
    const tax = part.cgst_minor + part.sgst_minor + part.igst_minor;
    return {
      name: l.name, hsn_sac: l.hsn_sac || "", gst_rate: l.gst_rate, qty: l.qty, ...part, tax_minor: tax, total_minor: part.taxable_minor + tax,
      gross_minor: part.taxable_minor, discount_minor: 0,
    };
  });
  const next = prev.map((p, i) => Object.fromEntries(COMPONENTS.map((k) => [k, (Number(p[k]) || 0) + out[i][k]])));
  return { lines: out, totals: sumLines(out), credited: next };
}

/**
 * GST-shaped lines for a document that has no GST block (non-GST documents, older invoices): one line per item with
 * the document's flat tax spread in proportion to taxable value, so credit notes can be issued against it too.
 */
function legacyLines(doc) {
  const items = Array.isArray(doc.items) ? doc.items : Array.isArray(doc.lines) ? doc.lines.map((l) => ({ name: l.description, qty: 1, unit_cents: l.amount_cents })) : [];
  const positive = items.filter((i) => (Number(i.qty) || 0) * (Number(i.unit_cents ?? i.amount_cents) || 0) > 0);
  if (!positive.length) {
    const total = Math.max(Number(doc.total_minor ?? doc.total_cents) || 0, 0);
    return [{ name: doc.title || doc.description || "Invoice", hsn_sac: "", gst_rate: 0, qty: 1, taxable_minor: total, cgst_minor: 0, sgst_minor: 0, igst_minor: 0, tax_minor: 0, total_minor: total }];
  }
  const gross = positive.map((i) => (Number(i.qty) || 1) * (Number(i.unit_cents) || 0));
  const discount = Math.max(Number(doc.discount_cents) || 0, 0);
  const taxable = allocate(gross.reduce((a, b) => a + b, 0) - discount, gross);
  const tax = allocate(Math.max(Number(doc.tax_cents) || 0, 0), taxable);
  return positive.map((i, k) => ({
    name: i.name, hsn_sac: "", gst_rate: Number(doc.tax_percent) || 0, qty: Number(i.qty) || 1, taxable_minor: taxable[k],
    // A flat "tax" that is not GST is carried in igst_minor only so the arithmetic is shared; non-GST documents never
    // reach a GST return.
    cgst_minor: 0, sgst_minor: 0, igst_minor: tax[k], tax_minor: tax[k], total_minor: taxable[k] + tax[k],
  }));
}

// ------------------------------------------------------------------ amount in words ----
const ONES = ["", "One", "Two", "Three", "Four", "Five", "Six", "Seven", "Eight", "Nine", "Ten", "Eleven", "Twelve", "Thirteen",
  "Fourteen", "Fifteen", "Sixteen", "Seventeen", "Eighteen", "Nineteen"];
const TENS = ["", "", "Twenty", "Thirty", "Forty", "Fifty", "Sixty", "Seventy", "Eighty", "Ninety"];
function below100(n) {
  if (n < 20) return ONES[n];
  return `${TENS[Math.floor(n / 10)]}${n % 10 ? ` ${ONES[n % 10]}` : ""}`;
}
function below1000(n) {
  const h = Math.floor(n / 100);
  const r = n % 100;
  return [h ? `${ONES[h]} Hundred` : "", r ? below100(r) : ""].filter(Boolean).join(" ");
}
/** Indian numbering: crore (10^7), lakh (10^5), thousand, hundred. 1,23,45,678 -> "One Crore Twenty Three Lakh ...". */
function indianWords(n) {
  if (n === 0) return "Zero";
  const parts = [];
  const crore = Math.floor(n / 1e7);
  if (crore) parts.push(`${indianWords(crore)} Crore`);
  let r = n % 1e7;
  const lakh = Math.floor(r / 1e5);
  if (lakh) parts.push(`${below100(lakh)} Lakh`);
  r %= 1e5;
  const thousand = Math.floor(r / 1000);
  if (thousand) parts.push(`${below100(thousand)} Thousand`);
  r %= 1000;
  if (r) parts.push(below1000(r));
  return parts.join(" ");
}
/** International numbering (thousand, million, billion) for other currencies. */
function intlWords(n) {
  if (n === 0) return "Zero";
  const scales = [[1e12, "Trillion"], [1e9, "Billion"], [1e6, "Million"], [1e3, "Thousand"]];
  const parts = [];
  let r = n;
  for (const [v, w] of scales) {
    const q = Math.floor(r / v);
    if (q) { parts.push(`${below1000(q)} ${w}`); r %= v; }
  }
  if (r) parts.push(below1000(r));
  return parts.join(" ");
}
const CURRENCY_WORDS = {
  INR: ["Rupees", "Paise"], USD: ["US Dollars", "Cents"], EUR: ["Euros", "Cents"], GBP: ["Pounds", "Pence"],
  AUD: ["Australian Dollars", "Cents"], CAD: ["Canadian Dollars", "Cents"], SGD: ["Singapore Dollars", "Cents"], AED: ["UAE Dirhams", "Fils"],
};
/**
 * Amount in words for a document total (minor units, two decimals): INR in the Indian system ("Rupees One Lakh Twenty
 * Three Thousand Four Hundred Fifty Six and Seventy Eight Paise Only"), other currencies in the international system.
 */
function amountInWords(minor, currency = "INR") {
  const cur = String(currency || "INR").toUpperCase();
  const n = Math.round(Number(minor) || 0);
  const neg = n < 0;
  const abs = Math.abs(n);
  const major = Math.floor(abs / 100);
  const fraction = abs % 100;
  const words = cur === "INR" ? indianWords : intlWords;
  const [unit, sub] = CURRENCY_WORDS[cur] || [cur, "Hundredths"];
  const head = cur === "INR" ? `${unit} ${words(major)}` : `${unit} ${words(major)}`;
  const tail = fraction ? ` and ${below100(fraction)} ${sub}` : "";
  return `${neg ? "Minus " : ""}${head}${tail} Only`;
}

// ------------------------------------------------------------------ GSTR-1 ----
const B2CL_LIMIT_MINOR = 100000 * 100; // inter-state B2C invoices above INR 1,00,000 go to B2CL (from August 2024)
const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
/** "2026-11-05" -> "05-Nov-2026" (the GST offline tool's date format). */
const gstDate = (ymd) => {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(ymd || ""));
  return m ? `${m[3]}-${MONTHS[Number(m[2]) - 1]}-${m[1]}` : "";
};
const rupees = (minor) => ((Number(minor) || 0) / 100).toFixed(2);
const csvCell = (v) => {
  const t = v === null || v === undefined ? "" : String(v);
  const safe = /^[=+\-@\t\r]/.test(t) && !/^-?\d/.test(t) ? `'${t}` : t; // never a spreadsheet formula
  return /[",\n\r]/.test(safe) ? `"${safe.replace(/"/g, '""')}"` : safe;
};
const toCsv = (header, rows) => `${[header, ...rows].map((r) => r.map(csvCell).join(",")).join("\n")}\n`;

/** Lines of a document grouped by GST rate: [{ rate, taxable, cgst, sgst, igst }]. */
function byRate(lines) {
  const m = new Map();
  for (const l of lines || []) {
    const r = Number(l.gst_rate) || 0;
    const cur = m.get(r) || { rate: r, taxable: 0, cgst: 0, sgst: 0, igst: 0 };
    cur.taxable += Number(l.taxable_minor) || 0;
    cur.cgst += Number(l.cgst_minor) || 0;
    cur.sgst += Number(l.sgst_minor) || 0;
    cur.igst += Number(l.igst_minor) || 0;
    m.set(r, cur);
  }
  return [...m.values()].sort((a, b) => a.rate - b.rate);
}

/**
 * GSTR-1-style CSV files for one seller and a date range, in the column layout of the GST offline tool's CSV
 * templates. `docs`: normalized documents
 *   { kind: "invoice" | "credit_note", number, date (YYYY-MM-DD), currency, total_minor, gst (the stored GST block),
 *     invoice_number?, invoice_date? (credit notes) }
 * Only GST documents (gst.supply.doc_type) of a regular seller are reported; bills of supply only count in the
 * documents-issued table. Amounts are in rupees; documents in another currency are listed in `warnings` (the CA
 * converts them at the notified rate). Returns { files: { "b2b.csv": text, ... }, summary, warnings }.
 */
function gstr1({ docs, from, to }) {
  const warnings = [];
  const inRange = (d) => d.date && d.date >= from && d.date <= to;
  const list = (docs || []).filter((d) => d && d.gst && d.gst.supply && inRange(d));
  const taxed = list.filter((d) => d.gst.supply.doc_type === "tax_invoice");
  for (const d of taxed) if (String(d.currency || "inr").toLowerCase() !== "inr") warnings.push(`${d.number}: amounts are in ${String(d.currency).toUpperCase()}; convert to rupees before filing.`);
  const invoices = taxed.filter((d) => d.kind === "invoice");
  const notes = taxed.filter((d) => d.kind === "credit_note");
  const pos = (d) => posLabel(d.gst.supply.place_of_supply?.code);
  const rc = (d) => (d.gst.supply.reverse_charge ? "Y" : "N");
  const isB2CL = (d) => !d.gst.supply.b2b && !d.gst.supply.export && d.gst.supply.tax === "igst" && (Number(d.total_minor) || 0) > B2CL_LIMIT_MINOR;

  const b2b = [];
  const b2cl = [];
  const exp = [];
  const b2csMap = new Map();
  const addB2cs = (d, sign) => {
    for (const r of byRate(d.gst.lines)) {
      const key = `${pos(d)}|${r.rate}`;
      const cur = b2csMap.get(key) || { pos: pos(d), rate: r.rate, taxable: 0 };
      cur.taxable += sign * r.taxable;
      b2csMap.set(key, cur);
    }
  };
  for (const d of invoices) {
    const s0 = d.gst.supply;
    if (s0.b2b) {
      for (const r of byRate(d.gst.lines)) b2b.push([d.gst.buyer.gstin, d.gst.buyer.name, d.number, gstDate(d.date), rupees(d.total_minor), pos(d), rc(d), "", "Regular B2B", "", r.rate, rupees(r.taxable), "0.00"]);
    } else if (s0.export) {
      for (const r of byRate(d.gst.lines)) exp.push([s0.tax === "igst" ? "WPAY" : "WOPAY", d.number, gstDate(d.date), rupees(d.total_minor), "", "", "", r.rate, rupees(r.taxable), "0.00"]);
    } else if (isB2CL(d)) {
      for (const r of byRate(d.gst.lines)) b2cl.push([d.number, gstDate(d.date), rupees(d.total_minor), pos(d), "", r.rate, rupees(r.taxable), "0.00", ""]);
    } else addB2cs(d, 1);
  }
  const cdnr = [];
  const cdnur = [];
  for (const n of notes) {
    const s0 = n.gst.supply;
    if (s0.b2b) {
      for (const r of byRate(n.gst.lines)) cdnr.push([n.gst.buyer.gstin, n.gst.buyer.name, n.number, gstDate(n.date), "C", pos(n), rc(n), "Regular B2B", rupees(n.total_minor), "", r.rate, rupees(r.taxable), "0.00"]);
    } else if (s0.export || (s0.tax === "igst" && (Number(n.invoice_total_minor) || 0) > B2CL_LIMIT_MINOR)) {
      const ur = s0.export ? (s0.tax === "igst" ? "EXPWP" : "EXPWOP") : "B2CL";
      for (const r of byRate(n.gst.lines)) cdnur.push([ur, n.number, gstDate(n.date), "C", ur === "B2CL" ? pos(n) : "", rupees(n.total_minor), "", r.rate, rupees(r.taxable), "0.00"]);
    } else addB2cs(n, -1); // B2C (small) credit notes are netted in B2CS
  }
  const b2cs = [...b2csMap.values()].filter((x) => x.taxable !== 0).sort((a, b) => (a.pos < b.pos ? -1 : a.pos > b.pos ? 1 : a.rate - b.rate))
    .map((x) => ["OE", x.pos, "", x.rate, rupees(x.taxable), "0.00", ""]);

  // HSN summary (Table 12), split B2B / B2C as on the portal since 2025.
  const hsnMap = new Map();
  for (const d of [...invoices, ...notes]) {
    const sign = d.kind === "credit_note" ? -1 : 1;
    const type = d.gst.supply.b2b ? "B2B" : "B2C";
    for (const l of d.gst.lines || []) {
      const key = `${type}|${l.hsn_sac || ""}|${Number(l.gst_rate) || 0}`;
      const cur = hsnMap.get(key) || { type, hsn: l.hsn_sac || "", desc: l.name || "", qty: 0, value: 0, rate: Number(l.gst_rate) || 0, taxable: 0, igst: 0, cgst: 0, sgst: 0 };
      cur.qty += sign * (Number(l.qty) || 0);
      cur.value += sign * (Number(l.total_minor) || 0);
      cur.taxable += sign * (Number(l.taxable_minor) || 0);
      cur.igst += sign * (Number(l.igst_minor) || 0);
      cur.cgst += sign * (Number(l.cgst_minor) || 0);
      cur.sgst += sign * (Number(l.sgst_minor) || 0);
      hsnMap.set(key, cur);
      if (!l.hsn_sac) warnings.push(`${d.number}: a line has no HSN / SAC code.`);
    }
  }
  const hsn = [...hsnMap.values()].map((h) => [h.type, h.hsn, h.desc, "NA", h.qty, rupees(h.value), h.rate, rupees(h.taxable), rupees(h.igst), rupees(h.cgst), rupees(h.sgst), "0.00"]);

  // Documents issued (Table 13): every numbered document in the range, per series.
  const series = new Map();
  for (const d of list) {
    const nature = d.kind === "credit_note" ? "Credit Note" : d.gst.supply.doc_type === "bill_of_supply" ? "Bill of Supply" : "Invoices for outward supply";
    const prefix = String(d.number || "").replace(/\d+$/, "");
    const key = `${nature}|${prefix}`;
    const cur = series.get(key) || { nature, numbers: [], cancelled: 0 };
    cur.numbers.push(d.number);
    if (d.cancelled) cur.cancelled++;
    series.set(key, cur);
  }
  const docsRows = [...series.values()].map((x) => {
    const sorted = [...x.numbers].sort((a, b) => (Number(String(a).match(/(\d+)$/)?.[1]) || 0) - (Number(String(b).match(/(\d+)$/)?.[1]) || 0));
    return [x.nature, sorted[0], sorted[sorted.length - 1], x.numbers.length, x.cancelled];
  });

  const files = {
    "b2b.csv": toCsv(["GSTIN/UIN of Recipient", "Receiver Name", "Invoice Number", "Invoice date", "Invoice Value", "Place Of Supply", "Reverse Charge", "Applicable % of Tax Rate", "Invoice Type", "E-Commerce GSTIN", "Rate", "Taxable Value", "Cess Amount"], b2b),
    "b2cl.csv": toCsv(["Invoice Number", "Invoice date", "Invoice Value", "Place Of Supply", "Applicable % of Tax Rate", "Rate", "Taxable Value", "Cess Amount", "E-Commerce GSTIN"], b2cl),
    "b2cs.csv": toCsv(["Type", "Place Of Supply", "Applicable % of Tax Rate", "Rate", "Taxable Value", "Cess Amount", "E-Commerce GSTIN"], b2cs),
    "cdnr.csv": toCsv(["GSTIN/UIN of Recipient", "Receiver Name", "Note Number", "Note Date", "Note Type", "Place Of Supply", "Reverse Charge", "Note Supply Type", "Note Value", "Applicable % of Tax Rate", "Rate", "Taxable Value", "Cess Amount"], cdnr),
    "cdnur.csv": toCsv(["UR Type", "Note Number", "Note Date", "Note Type", "Place Of Supply", "Note Value", "Applicable % of Tax Rate", "Rate", "Taxable Value", "Cess Amount"], cdnur),
    "exp.csv": toCsv(["Export Type", "Invoice Number", "Invoice date", "Invoice Value", "Port Code", "Shipping Bill Number", "Shipping Bill Date", "Rate", "Taxable Value", "Cess Amount"], exp),
    "hsn.csv": toCsv(["Type", "HSN", "Description", "UQC", "Total Quantity", "Total Value", "Rate", "Taxable Value", "Integrated Tax Amount", "Central Tax Amount", "State/UT Tax Amount", "Cess Amount"], hsn),
    "docs.csv": toCsv(["Nature of Document", "Sr. No. From", "Sr. No. To", "Total Number", "Cancelled"], docsRows),
  };
  const sum = (arr, k) => arr.reduce((a, d) => a + (Number(d.gst.totals?.[k]) || 0), 0);
  const summary = {
    from, to, invoices: invoices.length, credit_notes: notes.length, bills_of_supply: list.filter((d) => d.gst.supply.doc_type === "bill_of_supply").length,
    taxable_minor: sum(invoices, "taxable_minor") - sum(notes, "taxable_minor"),
    cgst_minor: sum(invoices, "cgst_minor") - sum(notes, "cgst_minor"),
    sgst_minor: sum(invoices, "sgst_minor") - sum(notes, "sgst_minor"),
    igst_minor: sum(invoices, "igst_minor") - sum(notes, "igst_minor"),
  };
  return { files, summary, warnings: [...new Set(warnings)] };
}

/** A YYYY-MM-DD range of at most `maxDays`, or throws. */
function cleanRange(from, to, maxDays = 400) {
  const ok = (d) => /^\d{4}-\d{2}-\d{2}$/.test(String(d || "")) && !Number.isNaN(Date.parse(`${d}T00:00:00Z`));
  if (!ok(from) || !ok(to)) throw new GstError("Pick a start and end date.");
  if (from > to) throw new GstError("The start date must be before the end date.");
  if ((Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / 86400000 > maxDays) throw new GstError(`Export at most ${maxDays} days at a time.`);
  return { from, to };
}

module.exports = {
  STATES, FOREIGN_POS, GST_RATES, DEFAULT_GST_RATE, DEFAULT_SAC, REGISTRATIONS, MAX_DOC_NUMBER, MAX_PREFIX, B2CL_LIMIT_MINOR,
  GstError, gstinCheckChar, validateGstin, validatePan, cleanHsnSac, cleanRate, stateName, posLabel,
  istDate, financialYear, cleanPrefix, formatDocNumber,
  cleanSellerProfile, isGstSeller, cleanBuyer, supplyFor, allocate, computeLines, sumLines, rateSummary, buildGst, recompute, docTitle, docNotes,
  creditLines, legacyLines, amountInWords, indianWords, gstr1, gstDate, cleanRange, toCsv,
};
