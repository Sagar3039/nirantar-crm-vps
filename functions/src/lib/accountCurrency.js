/**
 * A sub-account's currency on the server: its saved `business_currency` / `currency`, else its country's currency,
 * else INR (the product's home market). Server copy of src/lib/localeDefaults.js currencyForCountry /
 * currencyForAccount (keep the tables in step; tests/field-sweep.test.js compares them). The server has no viewer, so
 * the last fallback is the product default instead of the browser's country.
 *
 * Before this, deal writers (workflows, lead ads, the public API) and the reports fell back to USD, while the app's
 * own screens fell back to the country: a new Indian sub-account showed "$" on workflow-made deals and in Reporting
 * but "₹" on its dashboard. `business_currency` is only written when Settings > Business Profile is saved.
 */
const PRODUCT_DEFAULT_CURRENCY = "INR";

const EURO = ["DE", "FR", "IT", "ES", "NL", "IE", "BE", "AT", "PT", "FI", "GR", "LU"];
const CURRENCY_BY_COUNTRY = {
  IN: "INR", US: "USD", CA: "CAD", GB: "GBP", AU: "AUD", NZ: "NZD", AE: "AED", SA: "SAR", SG: "SGD", ZA: "ZAR",
  JP: "JPY", NP: "NPR", BD: "BDT", LK: "LKR", PK: "PKR", MY: "MYR", PH: "PHP", ID: "IDR",
  ...Object.fromEntries(EURO.map((c) => [c, "EUR"])),
};
const COUNTRY_CODE_BY_NAME = {
  india: "IN", "united states": "US", usa: "US", "united states of america": "US", canada: "CA",
  "united kingdom": "GB", uk: "GB", australia: "AU", "new zealand": "NZ", "united arab emirates": "AE", uae: "AE",
  "saudi arabia": "SA", singapore: "SG", "south africa": "ZA", japan: "JP", nepal: "NP", bangladesh: "BD",
  "sri lanka": "LK", pakistan: "PK", malaysia: "MY", philippines: "PH", indonesia: "ID", germany: "DE", france: "FR",
  italy: "IT", spain: "ES", netherlands: "NL", ireland: "IE", belgium: "BE", austria: "AT", portugal: "PT",
  finland: "FI", greece: "GR", luxembourg: "LU",
};

/** "India" / "IN" -> "INR"; null when the country is unknown. */
function currencyForCountry(country) {
  const raw = String(country || "").trim();
  if (!raw) return null;
  const code = raw.length === 2 ? raw.toUpperCase() : COUNTRY_CODE_BY_NAME[raw.toLowerCase()];
  return (code && CURRENCY_BY_COUNTRY[code]) || null;
}

/** ISO 4217 code for an account / sub-account document. */
function accountCurrency(account, fallback = PRODUCT_DEFAULT_CURRENCY) {
  const saved = String(account?.business_currency || account?.currency || "").trim().toUpperCase();
  if (/^[A-Z]{3}$/.test(saved)) return saved;
  return currencyForCountry(account?.country) || fallback;
}

module.exports = { PRODUCT_DEFAULT_CURRENCY, currencyForCountry, accountCurrency };
