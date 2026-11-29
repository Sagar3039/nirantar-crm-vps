/**
 * A sub-account's currency on the server, for the reports (reporting/math.js). One rule with the deal writers:
 * lib/dealModel.js currencyFor (saved currency, else the country's, else the time zone's country's, else INR), which
 * mirrors src/lib/localeDefaults.js. Reports used to fall back to USD.
 */
const { currencyFor, currencyForCountry } = require("./fbDealModel.cjs");

const PRODUCT_DEFAULT_CURRENCY = "INR";

const accountCurrency = (account) => currencyFor(account || {});

module.exports = { PRODUCT_DEFAULT_CURRENCY, currencyForCountry, accountCurrency };
