/**
 * Money in the billing screens. Amounts travel as integers in the currency's minor unit (paise for INR, cents for
 * USD) and are only turned into text here, so the UI never adds or multiplies floating-point rupees or dollars.
 *
 *   formatMoney(12345600, "INR")  -> "₹1,23,456.00"   (Indian grouping: lakh, crore)
 *   formatMoney(12345600, "USD")  -> "$123,456.00"
 *   toMinor("1,234.56", "INR")    -> 123456           (no float drift: 0.1 + 0.2 -> 30)
 *   fromMinor(123456, "INR")      -> 1234.56
 *
 * Pure: no DOM, importable from Node tests.
 */

/** Minor-unit digits per currency (ISO 4217). Everything not listed has 2. */
const EXPONENT = {
  JPY: 0, KRW: 0, VND: 0, CLP: 0, ISK: 0, UGX: 0, XAF: 0, XOF: 0, PYG: 0, RWF: 0, KMF: 0, GNF: 0, VUV: 0, XPF: 0,
  BHD: 3, KWD: 3, OMR: 3, JOD: 3, TND: 3, LYD: 3, IQD: 3,
};

/** "inr" / " INR " -> "INR"; anything that is not a 3-letter code -> the fallback. */
export function normalizeCurrency(currency, fallback = "USD") {
  const c = String(currency ?? "").trim().toUpperCase();
  return /^[A-Z]{3}$/.test(c) ? c : fallback;
}

export function currencyExponent(currency) {
  const c = normalizeCurrency(currency);
  return Object.prototype.hasOwnProperty.call(EXPONENT, c) ? EXPONENT[c] : 2;
}

/** INR is written the Indian way (1,23,456.00); everything else keeps the app's en-US default. */
export function defaultLocaleFor(currency) {
  return normalizeCurrency(currency) === "INR" ? "en-IN" : "en-US";
}

/** Plain decimal text for a number, without exponent notation and without binary noise (0.1 + 0.2 -> "0.3"). */
function decimalText(n) {
  if (!Number.isFinite(n)) return null;
  if (Math.abs(n) >= 1e15) return null; // more than any wallet or invoice; also past the safe-integer range in minor units
  if (Math.abs(n) < 1e-9) return "0";
  // 15 significant digits is the precision a double can round-trip, so this drops the noise in the last bits.
  const s = n.toPrecision(15);
  return s.includes("e") ? String(Number(s)) : s;
}

/**
 * Major units (number or text such as "1,234.50" or "₹ 500") -> integer minor units, rounded half away from zero at
 * the minor unit. Returns NaN for anything that is not a plain amount.
 */
export function toMinor(major, currency = "USD") {
  const exp = currencyExponent(currency);
  let text;
  if (typeof major === "number") text = decimalText(major);
  // Text: drop grouping commas and spaces, then a leading currency mark ("₹", "$", "Rs.", "INR").
  else if (typeof major === "string") text = major.replace(/[\s,]/g, "").replace(/^([+-]?)(?:rs\.?|[a-z]{3}|[^\w.+-])+/i, "$1");
  else return NaN;
  if (text == null) return NaN;
  const m = /^([+-])?(\d*)(?:\.(\d*))?$/.exec(text);
  if (!m || (!m[2] && !m[3])) return NaN;
  const sign = m[1] === "-" ? -1 : 1;
  const whole = (m[2] || "0").replace(/^0+(?=\d)/, "");
  const frac = m[3] || "";
  const kept = frac.padEnd(exp, "0").slice(0, exp);
  const next = frac.charAt(exp);
  const digits = `${whole}${kept}`;
  if (digits.length > 16) return NaN;
  let value = Number(digits) + (next && Number(next) >= 5 ? 1 : 0);
  if (!Number.isSafeInteger(value)) return NaN;
  value *= sign;
  return Object.is(value, -0) ? 0 : value;
}

/** Whole minor units, half away from zero (Math.round alone sends -12.5 to -12). */
const roundMinor = (x) => {
  const r = Math.sign(x) * Math.round(Math.abs(x));
  return Object.is(r, -0) ? 0 : r;
};

/** Integer minor units -> number of major units (the nearest double to the exact decimal, e.g. 1999 -> 19.99). */
export function fromMinor(minor, currency = "USD") {
  const n = Number(minor);
  if (!Number.isFinite(n)) return NaN;
  return roundMinor(n) / 10 ** currencyExponent(currency);
}

/** Integer minor units -> exact decimal text for an input field ("1999" -> "19.99", "-5" -> "-0.05"). */
export function minorToDecimalString(minor, currency = "USD") {
  const n = roundMinor(Number(minor));
  if (!Number.isFinite(n)) return "";
  const exp = currencyExponent(currency);
  const abs = String(Math.abs(n)).padStart(exp + 1, "0");
  const whole = exp ? abs.slice(0, -exp) : abs;
  const frac = exp ? abs.slice(-exp) : "";
  return `${n < 0 ? "-" : ""}${whole}${frac ? `.${frac}` : ""}`;
}

const formatters = new Map();
function formatterFor(locale, currency, digits) {
  const key = `${locale}|${currency}|${digits}`;
  if (!formatters.has(key)) {
    let f;
    try {
      f = new Intl.NumberFormat(locale, { style: "currency", currency, minimumFractionDigits: digits, maximumFractionDigits: digits });
    } catch {
      f = null; // unknown locale or currency: plain fallback below
    }
    formatters.set(key, f);
  }
  return formatters.get(key);
}

function render(abs, currency, locale, digits, { sign, negative }) {
  const f = formatterFor(locale, currency, digits);
  const body = f ? f.format(abs) : `${currency} ${abs.toFixed(digits)}`;
  if (negative) return `-${body}`;
  return sign && abs > 0 ? `+${body}` : body;
}

/**
 * Integer minor units -> display text in the currency.
 *   options.sign       prefix "+" on positive amounts (credits)
 *   options.trimZeros  drop ".00" on whole amounts (plan prices: "₹2,999", "$97")
 */
export function formatMoney(minor, currency = "USD", locale, { sign = false, trimZeros = false } = {}) {
  const cur = normalizeCurrency(currency);
  const exp = currencyExponent(cur);
  const n = roundMinor(Number(minor) || 0);
  const abs = Math.abs(n) / 10 ** exp;
  const whole = n % 10 ** exp === 0;
  return render(abs, cur, locale || defaultLocaleFor(cur), trimZeros && whole ? 0 : exp, { sign, negative: n < 0 });
}

/**
 * Decimals needed to show `micros` exactly, between 2 and 4: 30_000_000 -> 2 ("30.00"), 700 -> 4 ("0.0007"),
 * 1_230_000 -> 2 ("1.23"), 1_234_500 -> 4 ("1.2345"). Finer than 4 decimals is rounded to 4.
 */
export function microsDigits(micros) {
  const n = Math.abs(Math.round(Number(micros) || 0));
  if (n % 10_000 === 0) return 2;
  if (n % 1_000 === 0) return 3;
  return 4;
}

/**
 * Wallet and usage amounts are millionths of the currency's major unit (micros) so a 0.79c SMS stays exact.
 * Shown with `digits` decimals (4 by default). `digits: "auto"` shows 2 decimals unless the amount has sub-cent
 * precision (a single SMS or email charge), then up to 4: "$30.00", "$0.0007".
 */
export function formatMicros(micros, currency = "USD", locale, { digits = 4, sign = false } = {}) {
  const cur = normalizeCurrency(currency);
  const n = Number(micros) || 0;
  const abs = Math.abs(n) / 1e6;
  const d = digits === "auto" ? microsDigits(n) : digits;
  return render(abs, cur, locale || defaultLocaleFor(cur), d, { sign, negative: n < 0 && abs >= 0.5 * 10 ** -d });
}

/** The currency symbol on its own ("₹", "$"), for input labels such as "Recharge by (₹)". */
export function currencySymbol(currency = "USD", locale) {
  const cur = normalizeCurrency(currency);
  const f = formatterFor(locale || defaultLocaleFor(cur), cur, 0);
  if (!f || typeof f.formatToParts !== "function") return cur;
  return f.formatToParts(0).find((p) => p.type === "currency")?.value || cur;
}
